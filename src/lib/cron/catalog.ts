// No `run` field: keeps this catalog free of backend imports so the dashboard can read schedules without pulling in job logic.
export interface CronJobMeta {
  cron: string;
  name: string;
  intervalMs: number;
  lockTtlSeconds: number;
  // Shares another job's lock, so the two never run at the same time.
  lockAs?: string;
}

// Cloudflare invokes `scheduled` once per matching expression, concurrently, and the KV lock cannot
// serialize those calls. Plugin crons therefore run only on the invocation for this expression, so
// a coinciding minute (`*/5` + `*/10` + `*/30`) still runs each plugin cron once.
export const PLUGIN_CRON_TRIGGER = '*/5 * * * *';

export const CRON_JOBS: CronJobMeta[] = [
  { cron: '*/5 * * * *', name: 'ads.postback', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/5 * * * *', name: 'orders.auto-capture', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/5 * * * *', name: 'email.dispatch', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/5 * * * *', name: 'payment.event-compensation', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/5 * * * *', name: 'ecommerce.push-retry', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/5 * * * *', name: 'agent.watches', intervalMs: 5 * 60_000, lockTtlSeconds: 300 },
  { cron: '*/30 * * * *', name: 'commerce.catalog-sync', intervalMs: 30 * 60_000, lockTtlSeconds: 600 },
  { cron: '*/10 * * * *', name: 'fulfillment.sync', intervalMs: 10 * 60_000, lockTtlSeconds: 7200 },
  { cron: '*/30 * * * *', name: 'recall.dispatch', intervalMs: 30 * 60_000, lockTtlSeconds: 600 },
  { cron: '*/30 * * * *', name: 'analytics.conversion', intervalMs: 30 * 60_000, lockTtlSeconds: 3600 },
  // A run cut off mid-way never releases its lock, and every spend sync waits on it, so the TTL
  // stays near the real run time (10 to 12 minutes) instead of the full hour.
  { cron: '0 * * * *', name: 'ads.insights', intervalMs: 60 * 60_000, lockTtlSeconds: 1200 },
  { cron: '*/5 * * * *', name: 'ads.insights.active', intervalMs: 5 * 60_000, lockTtlSeconds: 300, lockAs: 'ads.insights' },
  { cron: '0 * * * *', name: 'currency.rates', intervalMs: 6 * 60 * 60_000, lockTtlSeconds: 600 },
  { cron: '0 3 * * *', name: 'maintenance.notification-logs', intervalMs: 24 * 60 * 60_000, lockTtlSeconds: 600 },
  { cron: '0 3 * * *', name: 'maintenance.jobs', intervalMs: 24 * 60 * 60_000, lockTtlSeconds: 600 },
];
