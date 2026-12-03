import { describe, expect, it, vi } from 'vitest';
import { WatchKeyRepository } from './keys';

const T0 = new Date('2026-12-02T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

const cmp = (actual: any, cond: any): boolean => {
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    if ('in' in cond) return cond.in.includes(actual);
    if ('lt' in cond) return actual != null && actual < cond.lt;
  }
  return actual === cond;
};

function makeDb() {
  const rows: any[] = [];
  const matches = (r: any, where: any) => Object.entries(where ?? {}).every(([k, v]) => cmp(r[k], v));
  const agentWatchKey = {
    rows,
    findMany: vi.fn(async ({ where }: any) => rows.filter((r) => matches(r, where))),
    groupBy: vi.fn(async ({ where }: any) => {
      const counts = new Map<string, number>();
      for (const r of rows.filter((row) => matches(row, where))) counts.set(r.watchId, (counts.get(r.watchId) ?? 0) + 1);
      return [...counts].map(([watchId, n]) => ({ watchId, _count: { _all: n } }));
    }),
    upsert: vi.fn(async ({ where, create, update }: any) => {
      const { watchId, key } = where.watchId_key;
      const hit = rows.find((r) => r.watchId === watchId && r.key === key);
      if (hit) return Object.assign(hit, update);
      const row = { id: `k${rows.length + 1}`, firstAlertAt: null, lastAlertAt: null, ...create };
      rows.push(row);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { count: hit.length };
    }),
    count: vi.fn(async ({ where }: any) => rows.filter((r) => matches(r, where)).length),
  };
  return { agentWatchKey };
}

describe('WatchKeyRepository', () => {
  it('returns known keys only', async () => {
    const db = makeDb();
    const repo = new WatchKeyRepository(db as any, db as any);
    await repo.upsertAlerting('w1', 'page:p1', T0);
    const got = await repo.get('w1', ['page:p1', 'page:p2']);
    expect([...got.keys()]).toEqual(['page:p1']);
    expect(got.get('page:p1')).toMatchObject({ state: 'alerting', firstAlertAt: T0.toISOString(), lastAlertAt: T0.toISOString(), lastSeenAt: T0.toISOString() });
    expect((await repo.get('w2', ['page:p1'])).size).toBe(0);
    expect((await repo.get('w1', [])).size).toBe(0);
  });

  it('keeps firstAlertAt while alerting and restarts it after the key returned to ok', async () => {
    const db = makeDb();
    const repo = new WatchKeyRepository(db as any, db as any);
    await repo.upsertAlerting('w1', 'page:p1', T0);
    await repo.upsertAlerting('w1', 'page:p1', at(30));
    expect(db.agentWatchKey.rows[0]).toMatchObject({ state: 'alerting', firstAlertAt: T0, lastAlertAt: at(30) });
    expect(await repo.expire('w1', at(31))).toBe(1);
    expect(db.agentWatchKey.rows[0].state).toBe('ok');
    await repo.upsertAlerting('w1', 'page:p1', at(90));
    expect(db.agentWatchKey.rows[0]).toMatchObject({ state: 'alerting', firstAlertAt: at(90), lastAlertAt: at(90) });
  });

  it('expires only alerting keys whose last alert is older than the cutoff', async () => {
    const db = makeDb();
    const repo = new WatchKeyRepository(db as any, db as any);
    await repo.upsertAlerting('w1', 'page:old', T0);
    await repo.upsertAlerting('w1', 'page:new', at(50));
    await repo.upsertAlerting('w2', 'page:old', T0);
    expect(await repo.expire('w1', at(10))).toBe(1);
    expect(db.agentWatchKey.rows.map((r) => `${r.watchId}/${r.key}=${r.state}`)).toEqual(['w1/page:old=ok', 'w1/page:new=alerting', 'w2/page:old=alerting']);
    expect(await repo.alertingCount('w1')).toBe(1);
    expect(await repo.alertingCounts(['w1', 'w2', 'w3'])).toEqual(new Map([['w1', 1], ['w2', 1]]));
    expect(await repo.alertingCounts([])).toEqual(new Map());
  });

  it('marks keys seen and deletes keys unseen since the cutoff', async () => {
    const db = makeDb();
    const repo = new WatchKeyRepository(db as any, db as any);
    await repo.upsertAlerting('w1', 'page:a', T0);
    await repo.upsertAlerting('w1', 'page:b', T0);
    await repo.markSeen('w1', ['page:a'], at(60));
    expect(db.agentWatchKey.rows.find((r) => r.key === 'page:a').lastSeenAt).toEqual(at(60));
    expect(await repo.deleteUnseenBefore(at(30))).toBe(1);
    expect(db.agentWatchKey.rows.map((r) => r.key)).toEqual(['page:a']);
  });

  it('builds keys from the entry', async () => {
    const { watchKeyFor } = await import('./keys');
    expect(watchKeyFor({ entityType: 'page', entityId: 'p1', entityLabel: 'LP' })).toBe('page:p1');
    expect(watchKeyFor({ entityType: 'config', entityId: null, entityLabel: 'email.config' })).toBe('config:email.config');
    expect(watchKeyFor({ entityType: 'request', entityId: null, entityLabel: null })).toBe('request:none');
  });
});
