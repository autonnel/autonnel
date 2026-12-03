// tenantId is auto-injected by the Prisma extension on every write/where.
import { Prisma } from '@prisma/client';
import { Domain, type DomainIdentity } from '../../domain/domain';
import type { DomainRepository } from '../../application/ports';
import { assertPagesUnlocked } from '@/lib/pages/page-lock';

type Client = ReturnType<typeof import('../../../platform/infra/prisma-tenant-extension').getTenantPrisma>;

type Row = { id: string; tenantId: string; host: string; isPrimary: boolean; staticSubdomain?: string | null; storage?: unknown } & Partial<DomainIdentity>;

function toDomain(row: Row): Domain {
  return Domain.rehydrate({
    id: row.id,
    tenantId: row.tenantId,
    host: row.host,
    isPrimary: row.isPrimary,
    staticSubdomain: row.staticSubdomain ?? null,
    storage: row.storage ?? null,
    identity: {
      storeName: row.storeName ?? null,
      logoUrl: row.logoUrl ?? null,
      faviconUrl: row.faviconUrl ?? null,
      fromEmail: row.fromEmail ?? null,
      fromName: row.fromName ?? null,
      replyTo: row.replyTo ?? null,
      timeZone: row.timeZone ?? null,
      noindex: row.noindex ?? null,
    },
  });
}

interface UnscopedDomainDelegate {
  findFirst(args: { where: { host: string }; select: { tenantId: true } }): Promise<{ tenantId: string } | null>;
}

export class PrismaDomainRepository implements DomainRepository {
  // `db` is tenant-extended (tenantId auto-injected); `baseDb` deliberately is NOT, because a
  // global host-uniqueness check must be able to see other tenants' rows.
  constructor(private readonly db: Client, private readonly baseDb: UnscopedDomainDelegate) {}

  async findByHostAcrossTenants(host: string): Promise<{ tenantId: string } | null> {
    return this.baseDb.findFirst({ where: { host }, select: { tenantId: true } });
  }

  async list(): Promise<Domain[]> {
    const rows = await this.db.domain.findMany({ orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] });
    return rows.map((r: Row) => toDomain(r));
  }

  async findById(id: string): Promise<Domain | null> {
    const row = await this.db.domain.findFirst({ where: { id } });
    return row ? toDomain(row as Row) : null;
  }

  async findByHost(host: string): Promise<Domain | null> {
    const row = await this.db.domain.findFirst({ where: { host } });
    return row ? toDomain(row as Row) : null;
  }

  async create(domain: Domain): Promise<Domain> {
    const row = await this.db.domain.create({
      data: { host: domain.host, isPrimary: domain.isPrimary } as never,
    });
    return toDomain(row as Row);
  }

  async setPrimary(id: string): Promise<Domain> {
    await this.db.domain.updateMany({ where: { isPrimary: true }, data: { isPrimary: false } as never });
    const row = await this.db.domain.update({ where: { id }, data: { isPrimary: true } as never });
    return toDomain(row as Row);
  }

  async updateIdentity(id: string, identity: DomainIdentity): Promise<Domain> {
    const row = await this.db.domain.update({ where: { id }, data: identity as never });
    return toDomain(row as Row);
  }

  async updateStorage(id: string, input: { staticSubdomain: string | null; storage: unknown }): Promise<Domain> {
    const storage = input.storage === null || input.storage === undefined ? Prisma.DbNull : (input.storage as Prisma.InputJsonValue);
    const row = await this.db.domain.update({ where: { id }, data: { staticSubdomain: input.staticSubdomain, storage } as never });
    return toDomain(row as Row);
  }

  async delete(id: string): Promise<void> {
    const rows = await this.db.pageDomain.findMany({ where: { domainId: id }, select: { pageId: true } });
    await assertPagesUnlocked(this.db as never, rows.map((r) => r.pageId));
    await this.db.domain.delete({ where: { id } });
  }
}
