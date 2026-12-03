import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma } from '@/lib/db';
import type { AuditEntryView } from '@/lib/audit/types';

export type WatchKeyState = 'ok' | 'alerting';

export interface WatchKeyView {
  key: string;
  state: WatchKeyState;
  firstAlertAt: string | null;
  lastAlertAt: string | null;
  lastSeenAt: string;
}

export const watchKeyFor = (entry: Pick<AuditEntryView, 'entityType' | 'entityId' | 'entityLabel'>): string =>
  `${entry.entityType}:${entry.entityId ?? entry.entityLabel ?? 'none'}`;

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

const toView = (r: any): WatchKeyView => ({
  key: r.key,
  state: r.state as WatchKeyState,
  firstAlertAt: iso(r.firstAlertAt),
  lastAlertAt: iso(r.lastAlertAt),
  lastSeenAt: new Date(r.lastSeenAt).toISOString(),
});

// Per-entity alert state of event watches. Callers hold the watch lock, so a key is not written concurrently.
export class WatchKeyRepository {
  constructor(
    private readonly db: any,
    private readonly baseDb?: any,
  ) {}

  async get(watchId: string, keys: string[]): Promise<Map<string, WatchKeyView>> {
    if (keys.length === 0) return new Map();
    const rows = await this.db.agentWatchKey.findMany({ where: { watchId, key: { in: [...new Set(keys)] } } });
    return new Map(rows.map((r: any) => [r.key, toView(r)]));
  }

  async upsertAlerting(watchId: string, key: string, at: Date): Promise<WatchKeyView> {
    const [existing] = (await this.get(watchId, [key])).values();
    const firstAlertAt = existing?.state === 'alerting' && existing.firstAlertAt ? new Date(existing.firstAlertAt) : at;
    const row = await this.db.agentWatchKey.upsert({
      where: { watchId_key: { watchId, key } },
      create: { watchId, key, state: 'alerting', firstAlertAt: at, lastAlertAt: at, lastSeenAt: at },
      update: { state: 'alerting', firstAlertAt, lastAlertAt: at, lastSeenAt: at },
    });
    return toView(row);
  }

  async markSeen(watchId: string, keys: string[], at: Date): Promise<number> {
    if (keys.length === 0) return 0;
    const res = await this.db.agentWatchKey.updateMany({ where: { watchId, key: { in: [...new Set(keys)] } }, data: { lastSeenAt: at } });
    return res.count;
  }

  // Alerting keys not matched since `before` (now minus the cooldown) return to ok.
  async expire(watchId: string, before: Date): Promise<number> {
    const res = await this.db.agentWatchKey.updateMany({ where: { watchId, state: 'alerting', lastSeenAt: { lt: before } }, data: { state: 'ok' } });
    return res.count;
  }

  async alertingCount(watchId: string): Promise<number> {
    return this.db.agentWatchKey.count({ where: { watchId, state: 'alerting' } });
  }

  async alertingCounts(watchIds: string[]): Promise<Map<string, number>> {
    if (watchIds.length === 0) return new Map();
    const rows = await this.db.agentWatchKey.groupBy({ by: ['watchId'], where: { watchId: { in: watchIds }, state: 'alerting' }, _count: { _all: true } });
    return new Map(rows.map((r: any) => [r.watchId, r._count._all]));
  }

  // Maintenance sweep across tenants.
  async deleteUnseenBefore(cutoff: Date): Promise<number> {
    const db = this.baseDb ?? getBasePrisma();
    const res = await db.agentWatchKey.deleteMany({ where: { lastSeenAt: { lt: cutoff } } });
    return res.count;
  }
}

export function makeWatchKeyRepository(): WatchKeyRepository {
  return new WatchKeyRepository(getTenantPrisma());
}
