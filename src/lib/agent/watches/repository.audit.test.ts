import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[] }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));

import { WatchRepository } from './repository';

const T0 = new Date('2026-12-02T10:00:00Z');

function makeDb() {
  const rows: any[] = [];
  return {
    agentWatch: {
      create: async ({ data }: any) => {
        const row = { id: `w${rows.length + 1}`, createdAt: T0, updatedAt: T0, ...data };
        rows.push(row);
        return row;
      },
      findFirst: async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null,
      updateMany: async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      deleteMany: async ({ where }: any) => {
        const i = rows.findIndex((r) => r.id === where.id);
        if (i < 0) return { count: 0 };
        rows.splice(i, 1);
        return { count: 1 };
      },
    },
  };
}

const spec = { schedule: { cron: '*/15 * * * *', timezone: 'UTC' }, notify: { channels: [{ type: 'slack', webhookUrl: 'https://hooks.slack.com/T/SECRET' }] } };

beforeEach(() => {
  h.entries.length = 0;
});

describe('watch audit entries', () => {
  it('created, updated, paused, resumed, deleted; never the spec itself', async () => {
    const repo = new WatchRepository(makeDb());
    const w = await repo.create({ ownerId: 'u1', name: 'Paid drop', sentence: 'Tell me when paid drops', spec, nextRunAt: T0, linkOrigin: null });
    await repo.update(w.id, { name: 'Paid orders drop', spec: { ...spec, schedule: { cron: '0 * * * *', timezone: 'UTC' } } });
    await repo.update(w.id, { state: 'paused', pausedReason: 'Paused by Ann' });
    await repo.update(w.id, { state: 'ok', pausedReason: null, consecutiveErrors: 0, nextRunAt: T0 });
    await repo.update('missing', { name: 'x' });
    await repo.remove(w.id);
    await repo.remove(w.id);
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityId, e.entityLabel])).toEqual([
      ['watch.created', 'watch', w.id, 'Paid drop'],
      ['watch.updated', 'watch', w.id, 'Paid orders drop'],
      ['watch.paused', 'watch', w.id, 'Paid orders drop'],
      ['watch.resumed', 'watch', w.id, 'Paid orders drop'],
      ['watch.deleted', 'watch', w.id, 'Paid orders drop'],
    ]);
    expect(h.entries[1].changes).toEqual([
      { field: 'name', before: 'Paid drop', after: 'Paid orders drop' },
      { field: 'spec', before: expect.any(String), after: expect.any(String) },
    ]);
    expect(h.entries[2].changes).toContainEqual({ field: 'state', before: 'ok', after: 'paused' });
    expect(JSON.stringify(h.entries)).not.toContain('SECRET');
  });

  it('taking a watch out of its goal is recorded', async () => {
    const repo = new WatchRepository(makeDb());
    const w = await repo.create({ ownerId: 'u1', name: 'Links', sentence: 's', spec, nextRunAt: T0, linkOrigin: null, goalId: 'g1', managedBy: 'agent' });
    await repo.update(w.id, { ownerId: 'u2', goalId: null, managedBy: null });
    expect(h.entries[1].changes).toEqual([
      { field: 'ownerId', before: 'u1', after: 'u2' },
      { field: 'goalId', before: 'g1', after: null },
    ]);
  });

  it('update and remove succeed when the audit-only read before them fails', async () => {
    const db = makeDb();
    const repo = new WatchRepository(db);
    const w = await repo.create({ ownerId: 'u1', name: 'Paid drop', sentence: 's', spec, nextRunAt: T0, linkOrigin: null });
    const real = db.agentWatch.findFirst;
    let fail = true;
    db.agentWatch.findFirst = async (args: any) => {
      if (fail) {
        fail = false;
        throw new Error('db down');
      }
      return real(args);
    };
    await expect(repo.update(w.id, { name: 'Renamed' })).resolves.toMatchObject({ name: 'Renamed' });
    fail = true;
    await expect(repo.remove(w.id)).resolves.toBe(true);
  });
});
