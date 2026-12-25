import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[], funnelPages: new Map<string, string[]>() }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/lib/audit/snapshot', () => ({
  auditFunnelBefore: async (id: string) => ({ name: id === 'f1' ? 'Main' : null, pageIds: h.funnelPages.get(id) ?? [] }),
  auditPagesBefore: async (ids: string[]) => ({ pageIds: ids, pageRefs: ids.map((pageId) => ({ pageId, url: `https://before/${pageId}`, funnelIds: ['f1'] })) }),
}));

import { ManageFunnelsService } from './manage-funnels.service';
import { ManageExperimentService } from './manage-experiment.service';
import { Experiment, ExperimentArm } from '../domain/experiment';
import { memoryFunnelTags } from './testing';
import type { ExperimentRepository, ExperimentWithArms, FunnelRecord, FunnelRepository } from './ports';

const funnel = (over: Partial<FunnelRecord> = {}): FunnelRecord => ({
  id: 'f1', name: 'Main', description: null, url: null, createdAt: new Date(), updatedAt: new Date(), ...over,
});

beforeEach(() => {
  h.entries.length = 0;
  h.funnelPages = new Map([['f1', ['p1', 'p2']], ['f2', ['p3']]]);
});

describe('ManageFunnelsService audit entries', () => {
  it('funnel.created', async () => {
    const repo = { create: vi.fn().mockResolvedValue(funnel()) } as unknown as FunnelRepository;
    await new ManageFunnelsService(repo, undefined, memoryFunnelTags()).create({ name: 'Main', attributes: { name: ['vip'], Project: ['A'] } });
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'funnel.created', entityType: 'funnel', entityId: 'f1', entityLabel: 'Main', changes: [{ field: 'name', before: null, after: 'Main' }, { field: 'tags', before: null, after: 'vip' }, { field: 'tags.Project', before: null, after: 'A' }] }),
    ]);
  });

  it('funnel.updated with the changed fields and the step pages', async () => {
    const repo = {
      findById: vi.fn().mockResolvedValue(funnel()),
      update: vi.fn().mockResolvedValue(funnel({ name: 'Renamed' })),
    } as unknown as FunnelRepository;
    await new ManageFunnelsService(repo, undefined, memoryFunnelTags({ f1: { Project: ['A'] } })).update('f1', { name: 'Renamed', attributes: { name: ['a'], Project: ['B'] } });
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'funnel.updated',
        entityLabel: 'Renamed',
        changes: [{ field: 'name', before: 'Main', after: 'Renamed' }, { field: 'tags.Project', before: 'A', after: 'B' }, { field: 'tags', before: null, after: 'a' }],
        context: { pageIds: ['p1', 'p2'] },
      }),
    ]);
  });

  it('funnel.deleted with the step pages captured before deletion', async () => {
    const repo = { findById: vi.fn().mockResolvedValue(funnel()), delete: vi.fn().mockResolvedValue(true) } as unknown as FunnelRepository;
    await new ManageFunnelsService(repo).remove('f1');
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'funnel.deleted', entityId: 'f1', entityLabel: 'Main' });
    expect(h.entries[0].context?.pageRefs?.map((r) => r.url)).toEqual(['https://before/p1', 'https://before/p2']);
  });

  it('nothing when the delete finds no funnel', async () => {
    const repo = { findById: vi.fn().mockResolvedValue(null), delete: vi.fn().mockResolvedValue(false) } as unknown as FunnelRepository;
    await expect(new ManageFunnelsService(repo).remove('x')).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });

  it('funnel.duplicated on the copy, naming the source', async () => {
    const repo = {
      findById: vi.fn().mockResolvedValue(funnel()),
      duplicate: vi.fn().mockResolvedValue(funnel({ id: 'f2', name: 'Main (Copy)' })),
    } as unknown as FunnelRepository;
    await new ManageFunnelsService(repo).duplicate('f1');
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'funnel.duplicated', entityId: 'f2', entityLabel: 'Main (Copy)', changes: [{ field: 'duplicatedFrom', before: null, after: 'f1' }], context: { pageIds: ['p3'] } }),
    ]);
  });
});

class FakeExperiments {
  current: ExperimentWithArms | null = null;
  private n = 0;
  repo = {
    findByFunnel: async () => this.current,
    findExperimentIdByFunnel: async () => this.current?.experiment.id ?? null,
    create: async (input: { funnelId: string; name: string; goal: { kind: 'order' } }) => {
      const experiment = Experiment.rehydrate({ id: 'e1', tenantId: 't', funnelId: input.funnelId, name: input.name, status: 'draft', goal: input.goal, winnerArmId: null });
      this.current = { experiment, arms: [], labels: {} };
      return this.current;
    },
    updateExperiment: async (exp: Experiment) => ({ ...this.current!, experiment: exp }),
    deleteExperiment: async () => {
      this.current = null;
    },
    addArm: async (arm: ExperimentArm) => {
      arm.id = `a${++this.n}`;
      this.current!.arms.push(arm);
      return this.current!;
    },
    updateArm: async () => this.current!,
    deleteArm: async (armId: string) => {
      this.current!.arms = this.current!.arms.filter((a) => a.id !== armId);
      return this.current!;
    },
  } as unknown as ExperimentRepository;
}

describe('ManageExperimentService audit entries', () => {
  let fake: FakeExperiments;
  let svc: ManageExperimentService;
  beforeEach(async () => {
    fake = new FakeExperiments();
    svc = new ManageExperimentService(fake.repo);
    await svc.create('f1', { name: 'Hero test', goal: { kind: 'order' } });
  });
  const last = () => h.entries[h.entries.length - 1];

  it('experiment.created, scoped to the funnel', () => {
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'experiment.created', entityType: 'experiment', entityId: 'e1', entityLabel: 'Hero test', context: { funnelIds: ['f1'], pageIds: [] } }),
    ]);
  });

  it('experiment.updated, experiment.started, experiment.concluded', async () => {
    await svc.update('f1', { name: 'Renamed' });
    expect(last()).toMatchObject({ action: 'experiment.updated', changes: [{ field: 'name', before: 'Hero test', after: 'Renamed' }] });
    await svc.update('f1', { action: 'start' });
    expect(last()).toMatchObject({ action: 'experiment.started', changes: [{ field: 'status', before: 'draft', after: 'running' }] });
    await svc.update('f1', { action: 'conclude', winnerArmId: 'a2' });
    expect(last()).toMatchObject({ action: 'experiment.concluded', changes: expect.arrayContaining([{ field: 'winner', before: null, after: 'Variant B' }]) });
    expect(h.entries.map((e) => e.action)).toEqual(['experiment.created', 'experiment.updated', 'experiment.started', 'experiment.concluded']);
  });

  it('experiment.arm_added, arm_updated, arm_removed with variant pages in context', async () => {
    await svc.addArm('f1', { name: 'Page C', weight: 20, targetPageId: 'p7' });
    expect(last()).toMatchObject({ action: 'experiment.arm_added', changes: [{ field: 'arms.Page C', before: null, after: 'weight 20' }] });
    expect(last().context?.pageIds).toEqual(['p7']);
    await svc.updateArm('f1', { armId: 'a3', weight: 30 });
    expect(last()).toMatchObject({ action: 'experiment.arm_updated', changes: [{ field: 'arms.Page C.weight', before: 20, after: 30 }] });
    await svc.removeArm('f1', 'a3');
    expect(last()).toMatchObject({ action: 'experiment.arm_removed', changes: [{ field: 'arms.Page C', before: 'weight 30', after: null }] });
    expect(last().context?.pageIds).toEqual(['p7']);
  });

  it('experiment.deleted', async () => {
    await svc.remove('f1');
    expect(last()).toMatchObject({ action: 'experiment.deleted', entityId: 'e1', context: { funnelIds: ['f1'] } });
  });

  it('nothing for a rejected change', async () => {
    h.entries.length = 0;
    await expect(svc.update('f1', { action: 'conclude' })).rejects.toThrow();
    await expect(svc.updateArm('f1', { armId: 'missing', weight: 5 })).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });
});
