import { describe, it, expect, vi } from 'vitest';

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    user: {
      findMany: async ({ where }: any) =>
        [{ id: 'u1', name: 'Ada', email: 'a@x' }, { id: 'u2', name: null, email: 'm@x' }].filter((u) => where.id.in.includes(u.id)),
    },
  }),
}));

import { withAuthorNames } from './authors';

const rev = (id: string, authorKind: 'person' | 'assistant', authorId: string | null) =>
  ({ id, target: 'core:store', before: null, after: 'x', authorId, authorKind, reason: null, conversationId: null, createdAt: '2026-12-03T00:00:00.000Z' }) as any;

describe('withAuthorNames', () => {
  it('names the person behind assistant revisions too', async () => {
    const out = await withAuthorNames([rev('r1', 'assistant', 'u2'), rev('r2', 'person', 'u1'), rev('r3', 'assistant', null)]);
    expect(out.map((r) => r.authorName)).toEqual(['m@x', 'Ada', null]);
  });
});
