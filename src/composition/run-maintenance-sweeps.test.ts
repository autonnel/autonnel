import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  jobDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 3 })),
  dispatchDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 5 })),
  pageEngagementDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 7 })),
  watchRunDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 9 })),
  auditLogDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 11 })),
  watchKeyDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 13 })),
  notFoundDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 15 })),
  checkoutSessionDeleteMany: vi.fn(async (_args: { where: Record<string, any> }) => ({ count: 17 })),
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    job: { deleteMany: h.jobDeleteMany },
    dispatch: { deleteMany: h.dispatchDeleteMany },
    pageEngagement: { deleteMany: h.pageEngagementDeleteMany },
    agentWatchRun: { deleteMany: h.watchRunDeleteMany },
    auditLog: { deleteMany: h.auditLogDeleteMany },
    agentWatchKey: { deleteMany: h.watchKeyDeleteMany },
    storefrontNotFound: { deleteMany: h.notFoundDeleteMany },
    checkoutSession: { deleteMany: h.checkoutSessionDeleteMany },
  }),
}));

import {
  runMaintenanceJobsCleanup,
  runMaintenanceNotificationLogsCleanup,
  runPageEngagementCleanup,
  runWatchRunsCleanup,
  runAuditLogCleanup,
  runWatchKeysCleanup,
  runNotFoundHitsCleanup,
  runCheckoutSessionsCleanup,
  runMaintenanceSweeps,
  WATCH_RUN_RETENTION_MS,
} from './run-maintenance-sweeps';

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60_000;

const DELEGATES: Record<string, ReturnType<typeof vi.fn>> = {
  job: h.jobDeleteMany,
  dispatch: h.dispatchDeleteMany,
  pageEngagement: h.pageEngagementDeleteMany,
  agentWatchRun: h.watchRunDeleteMany,
  auditLog: h.auditLogDeleteMany,
  agentWatchKey: h.watchKeyDeleteMany,
  storefrontNotFound: h.notFoundDeleteMany,
  checkoutSession: h.checkoutSessionDeleteMany,
};

function deleteManyArgs(delegate: keyof typeof DELEGATES): Record<string, any> {
  return DELEGATES[delegate].mock.calls[0]![0].where;
}

beforeEach(() => {
  h.jobDeleteMany.mockClear();
  h.dispatchDeleteMany.mockClear();
  h.pageEngagementDeleteMany.mockClear();
  h.watchRunDeleteMany.mockClear();
  h.auditLogDeleteMany.mockClear();
  h.watchKeyDeleteMany.mockClear();
  h.notFoundDeleteMany.mockClear();
  h.checkoutSessionDeleteMany.mockClear();
});

describe('maintenance sweeps', () => {
  it('deletes terminal jobs older than 7 days', async () => {
    const out = await runMaintenanceJobsCleanup(NOW);
    expect(out.deleted).toBe(3);
    const where = deleteManyArgs('job');
    expect(where.status).toEqual({ in: ['SUCCEEDED', 'FAILED', 'CANCELLED'] });
    expect(where.updatedAt.lt).toEqual(new Date(NOW - 7 * DAY));
  });

  it('deletes settled dispatch logs older than 30 days (no pending retry)', async () => {
    const out = await runMaintenanceNotificationLogsCleanup(NOW);
    expect(out.deleted).toBe(5);
    const where = deleteManyArgs('dispatch');
    expect(where.createdAt.lt).toEqual(new Date(NOW - 30 * DAY));
    expect(where.nextRetryAt).toBeNull();
  });

  it('drops page engagement rows past the retention window', async () => {
    const out = await runPageEngagementCleanup(NOW);
    expect(out.deleted).toBeGreaterThanOrEqual(0);
    const where = deleteManyArgs('pageEngagement');
    // 180 days
    expect(NOW - (where.createdAt.lt as Date).getTime()).toBe(180 * 24 * 60 * 60_000);
  });

  it('deletes runs older than 30 days', async () => {
    expect(WATCH_RUN_RETENTION_MS).toBe(30 * 24 * 60 * 60 * 1000);
    const out = await runWatchRunsCleanup(NOW);
    expect(out.deleted).toBe(9);
    const where = deleteManyArgs('agentWatchRun');
    expect(where).toEqual({ startedAt: { lt: new Date(NOW - 30 * DAY) } });
  });

  it('deletes audit log entries older than 365 days', async () => {
    const out = await runAuditLogCleanup(NOW);
    expect(out.deleted).toBe(11);
    expect(deleteManyArgs('auditLog')).toEqual({ occurredAt: { lt: new Date(NOW - 365 * DAY) } });
  });

  it('deletes watch keys unseen for 30 days', async () => {
    const out = await runWatchKeysCleanup(NOW);
    expect(out.deleted).toBe(13);
    expect(deleteManyArgs('agentWatchKey')).toEqual({ lastSeenAt: { lt: new Date(NOW - 30 * DAY) } });
  });

  it('deletes missing-page counters older than 30 days', async () => {
    const out = await runNotFoundHitsCleanup(NOW);
    expect(out.deleted).toBe(15);
    expect(deleteManyArgs('storefrontNotFound')).toEqual({ hourStart: { lt: new Date(NOW - 30 * DAY) } });
  });

  it('deletes expired checkout sessions', async () => {
    const out = await runCheckoutSessionsCleanup(NOW);
    expect(out.deleted).toBe(17);
    expect(deleteManyArgs('checkoutSession')).toEqual({ expiresAt: { lt: new Date(NOW) } });
  });

  it('runMaintenanceSweeps returns every count', async () => {
    const out = await runMaintenanceSweeps(NOW);
    expect(out).toEqual({ jobs: 3, dispatch: 5, engagement: 7, watchRuns: 9, watchKeys: 13, auditLog: 11, notFound: 15, checkoutSessions: 17 });
  });
});
