import { getCache } from "@/lib/adapters/cache";
import { createLogger } from "@/lib/logger";
import { getCurrentTenantId } from "@/lib/tenant/context";
import { DEFAULT_TENANT } from "@/modules/shared-kernel";
import { CRON_JOBS } from "./catalog";

const log = createLogger("Cron:sweep");

const lockTtlByName = new Map(CRON_JOBS.map((j) => [j.name, j.lockTtlSeconds]));
const intervalByName = new Map(CRON_JOBS.map((j) => [j.name, j.intervalMs]));
const lockNameByName = new Map(CRON_JOBS.map((j) => [j.name, j.lockAs ?? j.name]));

// Tenants of a multi-tenant host are swept independently, so each has its own lock and marker.
function tenantSuffix(): string {
  const tenantId = getCurrentTenantId();
  return tenantId === DEFAULT_TENANT ? "" : `:${tenantId}`;
}

export function cronLockKey(name: string): string {
  return `cron:lock:${name}${tenantSuffix()}`;
}

function lastRunKey(name: string): string {
  return `cron:last:${name}${tenantSuffix()}`;
}

// A tick can arrive a few ms before its nominal boundary. Comparing against the exact interval
// would then skip that tick and silently halve the job's real frequency, so the gate allows a
// 10% early margin: it suppresses the extra ticks it is meant to, never the on-schedule one.
const INTERVAL_TOLERANCE = 0.9;

// Runs one named cron sweep with three guarantees the tick relies on:
//   - error isolation: a throw is logged and swallowed so it can't abort the rest of the tick
//   - advisory locking: the catalog `lockTtlSeconds` gates concurrent ticks off the same sweep
//   - interval gating: the catalog `intervalMs` gates how OFTEN the sweep may run
// The interval gate is what makes a sweep's declared schedule real. The scheduled handler runs
// EVERY sweep on EVERY invocation, and the trigger list is the union of all jobs' cron
// expressions, so without this a job declaring `*/30` still ran every 5 minutes because some
// other job's `*/5` trigger fired the handler. Both the lock and the marker are best-effort
// (read-then-write on KV/memory, TTL-expiring).
// `schedule` covers sweeps outside the static catalog (plugin crons registered at runtime).
export async function runSweep<T>(
  name: string,
  fn: () => Promise<T>,
  schedule?: { intervalMs: number; lockTtlSeconds: number },
): Promise<T | undefined> {
  const cache = getCache();
  const ttl = schedule?.lockTtlSeconds ?? lockTtlByName.get(name);
  const intervalMs = schedule?.intervalMs ?? intervalByName.get(name);

  // Cheap pre-gate, OUTSIDE the lock. acquireLock is a KV write and releaseLock a KV delete, so
  // locking first made every job pay both on EVERY tick — including the overwhelming majority of
  // ticks where the interval gate below then skipped it immediately. With `*/5` in the trigger
  // list, a job declaring a 30-minute interval burned ~288 writes + ~288 deletes a day to do
  // nothing; across the catalog that was this namespace's entire write volume.
  // This gate is racy by construction and only filters the common case; the authoritative check
  // still runs under the lock.
  if (intervalMs && (await tooSoon(name, intervalMs))) {
    log.info("cron sweep skipped (ran within its interval)", { sweep: name, intervalMs });
    return undefined;
  }

  let locked = false;
  if (ttl) {
    locked = await cache.acquireLock(cronLockKey(lockNameByName.get(name) ?? name), ttl);
    if (!locked) {
      log.info("cron sweep skipped (locked by concurrent tick)", { sweep: name });
      return undefined;
    }
  }
  try {
    if (intervalMs) {
      // Authoritative re-check. Two ticks can both clear the pre-gate before either takes the
      // lock; without this the loser would run a second time the moment the winner released it.
      if (await tooSoon(name, intervalMs)) {
        log.info("cron sweep skipped (ran within its interval)", { sweep: name, intervalMs });
        return undefined;
      }
      // Stamped BEFORE the run: a slow or failing sweep must not re-fire on every tick and
      // hammer an upstream API. The next attempt comes at the next interval boundary.
      await cache.set(lastRunKey(name), Date.now(), Math.ceil(intervalMs / 1000));
    }
    return await fn();
  } catch (err) {
    log.error("cron sweep failed", { sweep: name, error: err });
    return undefined;
  } finally {
    if (locked) await cache.releaseLock(cronLockKey(lockNameByName.get(name) ?? name));
  }
}

// Lets a sweep that just covered another one's work push that one's next run back a full interval.
export async function markSweepRan(name: string): Promise<void> {
  const intervalMs = intervalByName.get(name);
  if (!intervalMs) return;
  try {
    await getCache().set(lastRunKey(name), Date.now(), Math.ceil(intervalMs / 1000));
  } catch (err) {
    log.warn("cron sweep marker write failed", { sweep: name, error: err });
  }
}

async function tooSoon(name: string, intervalMs: number): Promise<boolean> {
  const last = await getCache().get<number>(lastRunKey(name));
  const sinceMs = typeof last === "number" ? Date.now() - last : Number.POSITIVE_INFINITY;
  return sinceMs < intervalMs * INTERVAL_TOLERANCE;
}
