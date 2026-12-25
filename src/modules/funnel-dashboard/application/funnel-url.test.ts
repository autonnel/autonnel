import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[] }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/lib/audit/snapshot', () => ({
  auditFunnelBefore: async () => ({ name: 'Main', pageIds: ['p1'] }),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
}));

import { ManageFunnelsService } from './manage-funnels.service';
import type { FunnelRecord, FunnelRepository, FunnelUrlPort } from './ports';

const stored = { domainId: 'd1', domain: 'shop.com', path: 'sale' };
const funnel = (url: FunnelRecord['url'] = null): FunnelRecord => ({
  id: 'f1', name: 'Main', description: null, url, createdAt: new Date(), updatedAt: new Date(),
});

let repo: Record<string, ReturnType<typeof vi.fn>>;
let urls: { resolve: ReturnType<typeof vi.fn>; changed: ReturnType<typeof vi.fn> };
let service: ManageFunnelsService;

beforeEach(() => {
  h.entries.length = 0;
  repo = {
    create: vi.fn(async (input) => ({ ...funnel(), ...input })),
    findById: vi.fn(async () => funnel()),
    update: vi.fn(async (_id, patch) => funnel(patch.url ?? null)),
    delete: vi.fn(async () => true),
  };
  urls = { resolve: vi.fn(async () => stored), changed: vi.fn(async () => undefined) };
  service = new ManageFunnelsService(repo as unknown as FunnelRepository, urls as unknown as FunnelUrlPort);
});

describe('funnel URL', () => {
  it('saves the checked address, drops cached lookups and records one audit field', async () => {
    const updated = await service.update('f1', { url: { domain: 'shop.com', path: '/sale' } });
    expect(urls.resolve).toHaveBeenCalledWith({ domain: 'shop.com', path: '/sale' }, 'f1');
    expect(repo.update).toHaveBeenCalledWith('f1', { url: stored });
    expect(updated.url).toEqual(stored);
    expect(urls.changed).toHaveBeenCalledTimes(1);
    expect(h.entries[0]).toMatchObject({ action: 'funnel.updated', changes: [{ field: 'url', before: null, after: 'https://shop.com/sale' }] });
  });

  it('clears the address', async () => {
    repo.findById.mockResolvedValue(funnel(stored));
    await service.update('f1', { url: null });
    expect(urls.resolve).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith('f1', { url: null });
    expect(urls.changed).toHaveBeenCalledTimes(1);
    expect(h.entries[0].changes).toEqual([{ field: 'url', before: 'https://shop.com/sale', after: null }]);
  });

  it('writes nothing when the address is refused', async () => {
    urls.resolve.mockRejectedValue(new Error('taken'));
    await expect(service.update('f1', { name: 'X', url: { domain: 'shop.com', path: 'sale' } })).rejects.toThrow('taken');
    await expect(service.create({ name: 'X', url: { domain: 'shop.com', path: 'sale' } })).rejects.toThrow('taken');
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('creates a funnel with its address', async () => {
    await service.create({ name: 'X', url: { domain: 'shop.com', path: 'sale' } });
    expect(urls.resolve).toHaveBeenCalledWith({ domain: 'shop.com', path: 'sale' }, null);
    expect(repo.create).toHaveBeenCalledWith({ name: 'X', description: null, url: stored });
    expect(urls.changed).toHaveBeenCalledTimes(1);
  });

  it('leaves the cache alone on unrelated edits and drops it when the funnel is deleted', async () => {
    await service.update('f1', { name: 'Y' });
    expect(urls.changed).not.toHaveBeenCalled();
    await service.remove('f1');
    expect(urls.changed).toHaveBeenCalledTimes(1);
  });
});

describe('default funnel URL', () => {
  it('is saved and audited for a funnel without one', async () => {
    Object.assign(urls, { suggest: vi.fn(async () => stored) });
    expect(await service.assignDefaultUrl('f1', 'p1')).toEqual(stored);
    expect(repo.update).toHaveBeenCalledWith('f1', { url: stored });
    expect(urls.changed).toHaveBeenCalledTimes(1);
    expect(h.entries[0]).toMatchObject({ action: 'funnel.updated', changes: [{ field: 'url', before: null, after: 'https://shop.com/sale' }] });
  });

  it('never replaces an address', async () => {
    const suggest = vi.fn();
    Object.assign(urls, { suggest });
    repo.findById.mockResolvedValue(funnel(stored));
    expect(await service.assignDefaultUrl('f1', 'p1')).toBeNull();
    expect(suggest).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });
});
