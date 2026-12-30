import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getCurrentTenantId } from '../lib/tenant/context';

const h = vi.hoisted(() => ({ ran: [] as string[], find: vi.fn(), plugins: vi.fn(async () => 0) }));

vi.mock('../lib/cron/run-sweep', () => ({
  markSweepRan: vi.fn(),
  runSweep: vi.fn(async (name: string) => {
    h.ran.push(`${name}@${getCurrentTenantId()}`);
    if (name === 'recall.dispatch' && getCurrentTenantId() === 'bad') throw new Error('boom');
    return 0;
  }),
}));
vi.mock('./tenant-sweep-candidates', () => ({ findTenantSweepCandidates: h.find }));
vi.mock('./plugin-runtime', () => ({ runPluginCrons: h.plugins }));
vi.mock('./register-job-handlers', () => ({ registerAllJobHandlers: vi.fn() }));
vi.mock('./make-platform', async (orig) => ({
  ...(await orig<typeof import('./make-platform')>()),
  makePlatform: () => ({ pollPendingJobs: { poll: vi.fn() }, eventPublisher: {} }),
}));

import { runScheduled } from './scheduled-tick';

const none = {
  ads: [], 'ads.postback': [], payments: [], 'analytics.conversion': [], 'currency.rates': [], 'commerce.catalog-sync': [],
  'fulfillment.sync': [], 'email.dispatch': [], 'recall.dispatch': [], 'agent.watches': [],
};
const GLOBAL = ['jobs.poll@default', 'maintenance.jobs@default', 'outbox.drain@default'];

describe('runScheduled for several tenants', () => {
  beforeEach(() => {
    h.ran.length = 0;
    h.find.mockReset();
    h.plugins.mockClear();
  });

  it('runs tenant sweeps inside each candidate tenant and shared queues once', async () => {
    h.find.mockResolvedValue({ ...none, ads: ['t1', 't2'], payments: ['t2'] });
    await runScheduled({}, '*/5 * * * *', { tenantIds: ['t1', 't2', 't3'] });
    expect(h.find).toHaveBeenCalledWith(['t1', 't2', 't3']);
    expect([...h.ran].sort()).toEqual([
      ...GLOBAL,
      'ads.insights@t1', 'ads.insights@t2', 'ads.insights.active@t1', 'ads.insights.active@t2',
      'orders.auto-capture@t2', 'ecommerce.push-retry@t2', 'payment.event-compensation@t2',
    ].sort());
    expect(h.plugins).not.toHaveBeenCalled();
  });

  it('keeps going when one tenant fails', async () => {
    h.find.mockResolvedValue({ ...none, 'recall.dispatch': ['bad', 't2'] });
    await runScheduled({}, '*/5 * * * *', { tenantIds: ['bad', 't2'] });
    expect(h.ran).toContain('recall.dispatch@t2');
    expect(h.ran).toContain('maintenance.jobs@default');
  });

  it('still drains the shared queues when the tenant lookup fails', async () => {
    h.find.mockRejectedValue(new Error('db'));
    await runScheduled({}, '*/5 * * * *', { tenantIds: ['t1'] });
    expect([...h.ran].sort()).toEqual(GLOBAL);
  });

  it('runs everything for the default tenant without the option', async () => {
    await runScheduled({}, '*/5 * * * *');
    expect(h.find).not.toHaveBeenCalled();
    expect(h.plugins).toHaveBeenCalled();
    expect(h.ran.every((n) => n.endsWith('@default'))).toBe(true);
    expect(h.ran).toContain('recall.dispatch@default');
  });
});
