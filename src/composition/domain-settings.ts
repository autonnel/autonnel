import { Prisma, type Domain as DomainRow } from '@prisma/client';
import { makeSiteConfig } from '@/composition/make-site-config';
import { DomainNotFoundError } from '@/modules/site-config/application/manage-domains.service';
import type { Domain } from '@/modules/site-config/domain/domain';
import { resolveDomainStorage } from '@/lib/config/domain-storage';
import { verifyStorageConfig } from '@/lib/storage/verify-storage';
import type { SiteS3Config } from '@/lib/s3';
import { getSiteStaticUrl, staticSubdomainError } from '@/lib/static-url';
import { getBasePrisma } from '@/lib/db';
import { withTenantWhere } from '@/lib/repositories/tenant-helpers';
import { buildStoredTransport, toTransportDto, TransportInputError } from '@/lib/email/domain-transport';
import type { DomainEmailTransportDto, DomainEmailTransportInput } from '@/contracts/site-config';
import { prefixFields, recordDomainSettings } from '@/lib/audit/snapshot';

// Shared by the admin settings routes and the external API tools, so both validate the same way.
export class DomainSettingsInputError extends Error {}

const LIMITS = { endpoint: 2048, region: 64, bucket: 255, accessKeyId: 255, secretAccessKey: 1024, keyPrefix: 255 } as const;

function text(body: Record<string, unknown>, field: keyof typeof LIMITS): string {
  const v = body[field];
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new DomainSettingsInputError(`${field} must be a string`);
  if (v.length > LIMITS[field]) throw new DomainSettingsInputError(`${field} must be at most ${LIMITS[field]} characters`);
  return v.trim();
}

function normalizeSubdomain(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new DomainSettingsInputError('staticSubdomain must be a string or null');
  if (raw.length > 255) throw new DomainSettingsInputError('staticSubdomain must be at most 255 characters');
  const value = raw.trim();
  if (!value) return null;
  const error = staticSubdomainError(value);
  if (error) throw new DomainSettingsInputError(error);
  return value;
}

export async function findDomain(id: string): Promise<Domain> {
  const existing = (await makeSiteConfig().domains.list()).find((d) => d.id === id);
  if (!existing) throw new DomainNotFoundError(id);
  return existing;
}

/**
 * Replaces a domain's storage. A secret containing "****" (the masked value we return) keeps the
 * stored one. Non-null storage is verified with a real upload before it is saved.
 */
export async function saveDomainStorage(id: string, input: { staticSubdomain?: unknown; storage?: unknown }): Promise<Domain> {
  const staticSubdomain = normalizeSubdomain(input.staticSubdomain);
  const body = input.storage ?? null;
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) throw new DomainSettingsInputError('storage must be an object or null');

  const existing = await findDomain(id);
  if (staticSubdomain && !getSiteStaticUrl(staticSubdomain, existing.host)) {
    throw new DomainSettingsInputError(`${existing.host} has no registrable root domain for a bare label; enter a full hostname or https URL`);
  }

  let storage: SiteS3Config | null = null;
  if (body) {
    const fields = body as Record<string, unknown>;
    let secretAccessKey = text(fields, 'secretAccessKey');
    if (secretAccessKey.includes('****')) {
      secretAccessKey = (existing.storage as Partial<SiteS3Config> | null)?.secretAccessKey ?? '';
    }
    storage = {
      endpoint: text(fields, 'endpoint'),
      region: text(fields, 'region') || 'auto',
      bucket: text(fields, 'bucket'),
      accessKeyId: text(fields, 'accessKeyId'),
      secretAccessKey,
      keyPrefix: text(fields, 'keyPrefix'),
    };
    if (!storage.endpoint || !storage.bucket || !storage.accessKeyId || !storage.secretAccessKey) {
      throw new DomainSettingsInputError('endpoint, bucket, accessKeyId and secretAccessKey are required');
    }
    const resolved = await resolveDomainStorage({ host: existing.host, staticSubdomain, storage });
    if (!resolved.staticBase) {
      throw new DomainSettingsInputError('A static domain is required: uploads to this storage would have no public URL');
    }
    const verify = await verifyStorageConfig(storage, resolved.staticBase);
    if (!verify.ok) throw new DomainSettingsInputError(verify.error);
  }

  return makeSiteConfig().domains.updateStorage(id, { staticSubdomain, storage });
}

async function findDomainRow(id: string): Promise<DomainRow> {
  const row = await getBasePrisma().domain.findFirst({ where: withTenantWhere({ id }) });
  if (!row) throw new DomainNotFoundError(id);
  return row;
}

export async function getDomainEmailTransport(id: string): Promise<DomainEmailTransportDto> {
  return toTransportDto(await findDomainRow(id));
}

/** Blank secrets keep the stored ones; provider null falls back to the tenant-wide email config. */
export async function saveDomainEmailTransport(id: string, input: DomainEmailTransportInput): Promise<DomainEmailTransportDto> {
  const row = await findDomainRow(id);
  const before = await toTransportDto(row);
  let stored: ReturnType<typeof buildStoredTransport>;
  try {
    stored = buildStoredTransport(input, row.emailTransport);
  } catch (err) {
    if (err instanceof TransportInputError) throw new DomainSettingsInputError(err.message);
    throw err;
  }
  const updated = await getBasePrisma().domain.update({
    where: { id: row.id },
    data: { emailTransport: stored ? (stored as unknown as Prisma.InputJsonValue) : Prisma.DbNull },
  });
  const dto = await toTransportDto(updated);
  // Compared through the masked view; secret fields are redacted by name either way.
  await recordDomainSettings(row.id, prefixFields('email', before), prefixFields('email', dto), row.host);
  return dto;
}

/** Delivery failures come back as { ok: false } so the provider's message reaches the caller as is. */
export async function sendDomainTestEmail(id: string, to: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await findDomainRow(id);
  const { sendAdHocEmail } = await import('@/composition/make-messaging');
  try {
    await sendAdHocEmail({
      to,
      subject: `[${row.storeName || row.host}] Test email`,
      html: `<p>This is a test email sent for ${row.host}. Its email settings work.</p>`,
      text: `This is a test email sent for ${row.host}. Its email settings work.`,
    }, row.host);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
