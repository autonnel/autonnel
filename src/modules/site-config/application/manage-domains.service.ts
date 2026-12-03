import { Domain, DomainSet, normalizeDomainIdentity, type DomainIdentity } from '../domain/domain';
import type { DomainRepository } from './ports';
import { createLogger } from '../../../lib/logger';
import { auditDomainBefore, auditPagesBefore, prefixFields, recordDomainAudit, recordDomainSettings } from '@/lib/audit/snapshot';

const logger = createLogger('ManageDomainsService');

const EMAIL_IDENTITY_FIELDS = new Set(['fromEmail', 'fromName', 'replyTo']);

function identityFields(identity: DomainIdentity): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(identity).map(([k, v]) => [`${EMAIL_IDENTITY_FIELDS.has(k) ? 'email' : 'branding'}.${k}`, v]),
  );
}

const storageFields = (d: { staticSubdomain: string | null; storage: unknown }) => ({
  'storage.staticSubdomain': d.staticSubdomain,
  ...prefixFields('storage', d.storage),
});

export class ManageDomainsService {
  constructor(
    private readonly repo: DomainRepository,
    private readonly tenantId: () => string,
    private readonly hooks: {
      onDomainAdded?: (host: string) => Promise<void>;
      onDomainRemoved?: (host: string) => Promise<void>;
      onPrimaryChanged?: (previousPrimary: Domain | null) => Promise<void>;
    } = {},
    // Hosts that serve the admin app (ADMIN_DOMAIN); binding one would hide its storefront.
    private readonly isReservedHost: (host: string) => boolean = () => false,
  ) {}

  // The domain write is already committed, so a hook failure must not surface as an operation failure.
  private async runHook(hook: (() => Promise<void>) | undefined, name: string, host: string): Promise<void> {
    if (!hook) return;
    try {
      await hook();
    } catch (err) {
      logger.error(`${name} hook failed`, { host, tenantId: this.tenantId(), error: (err as Error).message });
    }
  }

  async list(): Promise<Domain[]> {
    return this.repo.list();
  }

  async add(input: { host: string; isPrimary?: boolean }): Promise<Domain> {
    const existing = await this.repo.list();
    const candidate = Domain.create({ tenantId: this.tenantId(), host: input.host, isPrimary: input.isPrimary });
    const set = new DomainSet(existing);
    const shouldBePrimary = set.resolveNewPrimary(candidate.isPrimary);
    if (this.isReservedHost(candidate.host)) throw new DomainReservedError(candidate.host);

    // Global check, not tenant-scoped: two tenants claiming one host makes host->tenant routing
    // ambiguous. The DB unique index is the real guard; this only produces a clean error first.
    if (await this.repo.findByHostAcrossTenants(candidate.host)) {
      throw new DomainConflictError(candidate.host);
    }
    candidate.isPrimary = false;
    let created: Domain;
    try {
      created = await this.repo.create(candidate);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new DomainConflictError(candidate.host);
      throw err;
    }
    const result = shouldBePrimary ? await this.repo.setPrimary(created.id) : created;
    const onAdded = this.hooks.onDomainAdded;
    await this.runHook(onAdded ? () => onAdded(candidate.host) : undefined, 'onDomainAdded', candidate.host);
    await recordDomainAudit({
      action: 'domain.added',
      domainId: result.id,
      host: result.host,
      pages: { pageIds: [] },
      changes: [{ field: 'isPrimary', before: null, after: result.isPrimary }],
      summary: (h) => `Added domain ${h}`,
    });
    return result;
  }

  async setPrimary(id: string): Promise<Domain> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new DomainNotFoundError(id);
    const previous = existing.isPrimary ? null : (await this.repo.list()).find((d) => d.isPrimary) ?? null;
    const updated = await this.repo.setPrimary(id);
    if (!existing.isPrimary) {
      const hook = this.hooks.onPrimaryChanged;
      await this.runHook(hook ? () => hook(previous) : undefined, 'onPrimaryChanged', existing.host);
      await recordDomainAudit({
        action: 'domain.primary_changed',
        domainId: id,
        host: existing.host,
        changes: [{ field: 'primary', before: previous?.host ?? null, after: existing.host }],
        summary: (h) => `Made ${h} the fallback default domain`,
      });
    }
    return updated;
  }

  async updateIdentity(id: string, raw: Partial<Record<keyof DomainIdentity, unknown>>): Promise<Domain> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new DomainNotFoundError(id);
    const updated = await this.repo.updateIdentity(id, normalizeDomainIdentity(raw));
    await recordDomainSettings(id, identityFields(existing.identity), identityFields(updated.identity), existing.host);
    return updated;
  }

  async updateStorage(id: string, input: { staticSubdomain: string | null; storage: unknown }): Promise<Domain> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new DomainNotFoundError(id);
    const updated = await this.repo.updateStorage(id, input);
    await recordDomainSettings(id, storageFields(existing), storageFields(input), existing.host);
    return updated;
  }

  async remove(id: string): Promise<void> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new DomainNotFoundError(id);
    if (existing.isPrimary && (await this.repo.list()).length > 1) throw new PrimaryDomainRemovalError(existing.host);
    const pages = await auditPagesBefore((await auditDomainBefore(id)).pageIds, existing.host);
    await this.repo.delete(id);
    const onRemoved = this.hooks.onDomainRemoved;
    await this.runHook(onRemoved ? () => onRemoved(existing.host) : undefined, 'onDomainRemoved', existing.host);
    await recordDomainAudit({ action: 'domain.removed', domainId: id, host: existing.host, pages, summary: (h) => `Removed domain ${h}` });
  }
}

export class DomainConflictError extends Error {
  constructor(host: string) {
    super(`Domain already in use: ${host}`);
    this.name = 'DomainConflictError';
  }
}

export class DomainNotFoundError extends Error {
  constructor(id: string) {
    super(`Domain not found: ${id}`);
    this.name = 'DomainNotFoundError';
  }
}

export class DomainReservedError extends Error {
  constructor(host: string) {
    super(`${host} serves the admin (ADMIN_DOMAIN), so it cannot also be a storefront domain`);
    this.name = 'DomainReservedError';
  }
}

export class PrimaryDomainRemovalError extends Error {
  constructor(host: string) {
    super(`${host} is the fallback default domain. Set another domain as the fallback default before removing it.`);
    this.name = 'PrimaryDomainRemovalError';
  }
}
