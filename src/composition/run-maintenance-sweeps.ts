import { getBasePrisma } from '../lib/db';
import { createLogger } from '../lib/logger';
import { WatchRepository } from '../lib/agent/watches/repository';
import { WatchKeyRepository } from '../lib/agent/watches/keys';
import { AuditRepository, AUDIT_RETENTION_MS } from '../lib/audit/repository';

const logger = createLogger('MaintenanceSweeps');

const TERMINAL_JOB_STATUSES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
const JOB_RETENTION_MS = 7 * 24 * 60 * 60_000;
const DISPATCH_RETENTION_MS = 30 * 24 * 60 * 60_000;
const ENGAGEMENT_RETENTION_MS = 180 * 24 * 60 * 60_000;
export const WATCH_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const WATCH_KEY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const NOT_FOUND_RETENTION_MS = 30 * 24 * 60 * 60_000;

// maintenance.jobs: drop terminal Job rows past retention so the queue table stays bounded.
export async function runMaintenanceJobsCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const cutoff = new Date(now - JOB_RETENTION_MS);
  const res = await getBasePrisma().job.deleteMany({
    where: { status: { in: [...TERMINAL_JOB_STATUSES] }, updatedAt: { lt: cutoff } },
  });
  logger.info('maintenance.jobs cleanup finished', { deleted: res.count });
  return { deleted: res.count };
}

// maintenance.notification-logs: drop settled Dispatch rows past retention (no pending retry).
export async function runMaintenanceNotificationLogsCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const cutoff = new Date(now - DISPATCH_RETENTION_MS);
  const res = await getBasePrisma().dispatch.deleteMany({
    where: { createdAt: { lt: cutoff }, nextRetryAt: null },
  });
  logger.info('maintenance.notification-logs cleanup finished', { deleted: res.count });
  return { deleted: res.count };
}

// maintenance.jobs: drop page engagement rows past retention. Cross-tenant, so
// it runs on the base client like the sweeps above it.
export async function runPageEngagementCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const cutoff = new Date(now - ENGAGEMENT_RETENTION_MS);
  const res = await getBasePrisma().pageEngagement.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  logger.info('page engagement cleanup finished', { deleted: res.count });
  return { deleted: res.count };
}

export async function runWatchRunsCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const cutoff = new Date(now - WATCH_RUN_RETENTION_MS);
  const deleted = await new WatchRepository(null, getBasePrisma()).deleteRunsBefore(cutoff);
  logger.info('watch runs cleanup finished', { deleted });
  return { deleted };
}

export async function runWatchKeysCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const deleted = await new WatchKeyRepository(null, getBasePrisma()).deleteUnseenBefore(new Date(now - WATCH_KEY_RETENTION_MS));
  logger.info('watch keys cleanup finished', { deleted });
  return { deleted };
}

export async function runAuditLogCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const deleted = await new AuditRepository(null, getBasePrisma()).deleteBefore(new Date(now - AUDIT_RETENTION_MS));
  logger.info('audit log cleanup finished', { deleted });
  return { deleted };
}

export async function runNotFoundHitsCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const res = await getBasePrisma().storefrontNotFound.deleteMany({
    where: { hourStart: { lt: new Date(now - NOT_FOUND_RETENTION_MS) } },
  });
  logger.info('not-found hits cleanup finished', { deleted: res.count });
  return { deleted: res.count };
}

export async function runCheckoutSessionsCleanup(now: number = Date.now()): Promise<{ deleted: number }> {
  const res = await getBasePrisma().checkoutSession.deleteMany({
    where: { expiresAt: { lt: new Date(now) } },
  });
  logger.info('checkout sessions cleanup finished', { deleted: res.count });
  return { deleted: res.count };
}

export async function runMaintenanceSweeps(
  now: number = Date.now(),
): Promise<{ jobs: number; dispatch: number; engagement: number; watchRuns: number; watchKeys: number; auditLog: number; notFound: number; checkoutSessions: number }> {
  const jobs = await runMaintenanceJobsCleanup(now);
  const dispatch = await runMaintenanceNotificationLogsCleanup(now);
  const engagement = await runPageEngagementCleanup(now);
  const watchRuns = await runWatchRunsCleanup(now);
  const watchKeys = await runWatchKeysCleanup(now);
  const auditLog = await runAuditLogCleanup(now);
  const notFound = await runNotFoundHitsCleanup(now);
  const checkoutSessions = await runCheckoutSessionsCleanup(now);
  return {
    jobs: jobs.deleted,
    dispatch: dispatch.deleted,
    engagement: engagement.deleted,
    watchRuns: watchRuns.deleted,
    watchKeys: watchKeys.deleted,
    auditLog: auditLog.deleted,
    notFound: notFound.deleted,
    checkoutSessions: checkoutSessions.deleted,
  };
}
