import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { RevisionView } from './types';

export async function withAuthorNames(revisions: RevisionView[]): Promise<RevisionView[]> {
  const ids = [...new Set(revisions.filter((r) => r.authorId).map((r) => r.authorId!))];
  if (ids.length === 0) return revisions;
  const users: Array<{ id: string; name: string | null; email: string }> = await (getTenantPrisma() as any).user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true },
  });
  const names = new Map(users.map((u) => [u.id, u.name || u.email]));
  return revisions.map((r) => ({ ...r, authorName: r.authorId ? (names.get(r.authorId) ?? null) : null }));
}

export async function suggestionAuthorNames<T extends { authorId: string | null }>(rows: T[]): Promise<Array<T & { authorName: string | null }>> {
  const ids = [...new Set(rows.map((r) => r.authorId).filter((id): id is string => !!id))];
  if (ids.length === 0) return rows.map((r) => ({ ...r, authorName: null }));
  const users: Array<{ id: string; name: string | null; email: string }> = await (getTenantPrisma() as any).user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true },
  });
  const names = new Map(users.map((u) => [u.id, u.name || u.email]));
  return rows.map((r) => ({ ...r, authorName: r.authorId ? (names.get(r.authorId) ?? null) : null }));
}
