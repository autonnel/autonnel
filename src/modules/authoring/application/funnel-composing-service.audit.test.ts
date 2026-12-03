import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[], snapshots: [] as string[][] }));
vi.mock('@/lib/audit/record', () => ({ recordAudit: (entry: AuditEntryInput) => h.entries.push(entry) }));
vi.mock('@/lib/audit/snapshot', () => ({
  auditPagesBefore: async (ids: string[]) => {
    h.snapshots.push(ids);
    return { pageIds: ids, pageRefs: ids.map((pageId) => ({ pageId, url: `https://before/${pageId}`, funnelIds: ['f1'] })) };
  },
}));

import { FunnelComposingService } from './funnel-composing-service';
import { Funnel } from '../domain/funnel';

function setup(steps: Array<{ stepSlug: string; pageId: string }>, opts: { failSave?: boolean } = {}) {
  const funnel = Funnel.create({ id: 'f1', name: 'Main' });
  for (const s of steps) funnel.addStep(s);
  const funnels = {
    load: vi.fn().mockResolvedValue(funnel),
    save: vi.fn(async () => {
      if (opts.failSave) throw new Error('db down');
    }),
    lastPublishedVersion: vi.fn(),
  };
  const sut = new FunnelComposingService({ funnels, pages: { exists: vi.fn().mockResolvedValue(true) }, events: { publish: vi.fn() } });
  return { funnel, sut };
}

describe('FunnelComposingService audit entries', () => {
  beforeEach(() => {
    h.entries.length = 0;
    h.snapshots.length = 0;
  });

  it('funnel.step_added with the step pages', async () => {
    const { sut } = setup([{ stepSlug: 'lp', pageId: 'p1' }]);
    await sut.addStep({ funnelId: 'f1', stepSlug: 'checkout', pageId: 'p2' });
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'funnel.step_added',
        entityType: 'funnel',
        entityId: 'f1',
        entityLabel: 'Main',
        changes: [{ field: 'steps.checkout', before: null, after: 'p2' }],
        context: { pageIds: ['p1', 'p2'] },
      }),
    ]);
  });

  it('funnel.step_removed with the pages captured before removal', async () => {
    const { sut } = setup([{ stepSlug: 'lp', pageId: 'p1' }, { stepSlug: 'up', pageId: 'p2' }]);
    await sut.removeStep({ funnelId: 'f1', pageId: 'p2' });
    const [entry] = h.entries;
    expect(h.entries).toHaveLength(1);
    expect(entry).toMatchObject({ action: 'funnel.step_removed', changes: [{ field: 'steps.up', before: 'p2', after: null }] });
    expect(h.snapshots).toEqual([['p1', 'p2']]);
    expect(entry.context?.pageRefs?.map((r) => r.url)).toEqual(['https://before/p1', 'https://before/p2']);
  });

  it('funnel.step_replaced with both pages in context', async () => {
    const { sut } = setup([{ stepSlug: 'lp', pageId: 'p1' }]);
    await sut.replaceStep({ funnelId: 'f1', fromPageId: 'p1', toPageId: 'p9' });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'funnel.step_replaced', changes: [{ field: 'steps.lp', before: 'p1', after: 'p9' }] });
    expect(h.entries[0].context?.pageIds).toEqual(['p1', 'p9']);
    expect(h.entries[0].context?.pageRefs?.[0].pageId).toBe('p1');
  });

  it('funnel.step_slug_changed', async () => {
    const { sut } = setup([{ stepSlug: 'lp', pageId: 'p1' }]);
    await sut.setStepSlug({ funnelId: 'f1', pageId: 'p1', stepSlug: 'start' });
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'funnel.step_slug_changed', changes: [{ field: 'steps.p1.stepSlug', before: 'lp', after: 'start' }], context: { pageIds: ['p1'] } }),
    ]);
  });

  it('nothing when the save fails', async () => {
    const { sut } = setup([{ stepSlug: 'lp', pageId: 'p1' }], { failSave: true });
    await expect(sut.removeStep({ funnelId: 'f1', pageId: 'p1' })).rejects.toThrow();
    await expect(sut.addStep({ funnelId: 'f1', stepSlug: 'x', pageId: 'p2' })).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });
});
