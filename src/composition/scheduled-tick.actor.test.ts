import { describe, it, expect, vi } from 'vitest';
import { getAuditActor, getAuditDefer } from '../lib/tenant/context';

const seen = vi.hoisted(() => [] as unknown[]);
const writes = vi.hoisted(() => ({ done: 0, deferred: 0 }));

vi.mock('../lib/cron/run-sweep', () => ({
  runSweep: vi.fn(async () => {
    seen.push(getAuditActor());
    const defer = getAuditDefer();
    if (defer) {
      writes.deferred++;
      defer(new Promise<void>((resolve) => setTimeout(() => {
        writes.done++;
        resolve();
      }, 5)));
    }
    return 0;
  }),
}));
vi.mock('./plugin-runtime', () => ({ runPluginCrons: vi.fn(async () => 0) }));
vi.mock('./register-job-handlers', () => ({ registerAllJobHandlers: vi.fn() }));
vi.mock('./make-platform', async (orig) => ({
  ...(await orig<typeof import('./make-platform')>()),
  makePlatform: () => ({ pollPendingJobs: { poll: vi.fn() }, eventPublisher: {} }),
}));

import { runScheduled } from './scheduled-tick';

describe('runScheduled audit actor', () => {
  it('runs every sweep as the cron actor', async () => {
    await runScheduled({}, '*/5 * * * *');
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.every((a) => (a as { kind: string }).kind === 'cron')).toBe(true);
  });

  it('waits for every deferred audit write before the tick returns', async () => {
    writes.done = 0;
    writes.deferred = 0;
    await runScheduled({}, '*/5 * * * *');
    expect(writes.deferred).toBeGreaterThan(5);
    expect(writes.done).toBe(writes.deferred);
  });
});
