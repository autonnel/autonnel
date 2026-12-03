import { describe, it, expect, vi } from 'vitest';
import { backfillScriptDomains, type LegacyScript } from './backfill-script-domains';

const legacy: LegacyScript[] = [
  { id: 's1', name: 'GA', content: '<ga/>', position: 'HEAD', enabled: true, order: 0 },
  { id: 's2', name: 'Chat', content: '<chat/>', position: 'BODY_END', enabled: false, order: 1 },
];

describe('backfillScriptDomains', () => {
  it('copies each pre-domain script onto every domain and drops the original', async () => {
    const replaceWithCopies = vi.fn(async (_ids: string[], copies: unknown[]) => copies.length);
    const res = await backfillScriptDomains({ listUnassigned: async () => legacy, listDomainIds: async () => ['a', 'b'], replaceWithCopies });
    expect(res.copied).toBe(4);
    const [ids, copies] = replaceWithCopies.mock.calls[0]!;
    expect(ids).toEqual(['s1', 's2']);
    expect(copies).toContainEqual({ name: 'Chat', content: '<chat/>', position: 'BODY_END', enabled: false, order: 1, domainId: 'b' });
    expect((copies as Array<Record<string, unknown>>).some((c) => 'id' in c)).toBe(false);
  });

  it('waits for a first domain and is a no-op once nothing is unassigned', async () => {
    const replaceWithCopies = vi.fn();
    expect(await backfillScriptDomains({ listUnassigned: async () => legacy, listDomainIds: async () => [], replaceWithCopies })).toEqual({ copied: 0 });
    expect(await backfillScriptDomains({ listUnassigned: async () => [], listDomainIds: async () => ['a'], replaceWithCopies })).toEqual({ copied: 0 });
    expect(replaceWithCopies).not.toHaveBeenCalled();
  });
});
