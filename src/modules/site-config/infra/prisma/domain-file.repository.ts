// tenantId is auto-injected by the Prisma extension on every write/where.
import type { DomainFileMeta } from '../../domain/domain-file';
import type { DomainFileRepository, DomainFileWrite } from '../../application/ports';

type Client = ReturnType<typeof import('../../../platform/infra/prisma-tenant-extension').getTenantPrisma>;

const META = {
  id: true,
  domainId: true,
  path: true,
  contentType: true,
  size: true,
  sha256: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class PrismaDomainFileRepository implements DomainFileRepository {
  constructor(private readonly db: Client) {}

  list(domainId: string): Promise<DomainFileMeta[]> {
    return this.db.domainFile.findMany({ where: { domainId }, select: META, orderBy: { path: 'asc' } });
  }

  findById(id: string): Promise<DomainFileMeta | null> {
    return this.db.domainFile.findFirst({ where: { id }, select: META });
  }

  findByPath(domainId: string, path: string): Promise<DomainFileMeta | null> {
    return this.db.domainFile.findFirst({ where: { domainId, path }, select: META });
  }

  async readContent(domainId: string, path: string): Promise<{ meta: DomainFileMeta; content: Uint8Array } | null> {
    const row = await this.db.domainFile.findFirst({ where: { domainId, path }, select: { ...META, content: true } });
    if (!row) return null;
    const { content, ...meta } = row;
    return { meta, content: new Uint8Array(content) };
  }

  create(domainId: string, input: DomainFileWrite): Promise<DomainFileMeta> {
    return this.db.domainFile.create({ data: { ...input, content: input.content as Uint8Array<ArrayBuffer>, domainId } as never, select: META });
  }

  update(id: string, patch: Partial<DomainFileWrite>): Promise<DomainFileMeta> {
    return this.db.domainFile.update({ where: { id }, data: patch as never, select: META });
  }

  async delete(id: string): Promise<void> {
    await this.db.domainFile.delete({ where: { id } });
  }

  async usage(domainId: string): Promise<{ count: number; bytes: number }> {
    const agg = await this.db.domainFile.aggregate({ where: { domainId }, _count: { _all: true }, _sum: { size: true } });
    return { count: agg._count._all, bytes: agg._sum.size ?? 0 };
  }
}
