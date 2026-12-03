import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ markDue: vi.fn(async () => 0), sweep: vi.fn(async () => ({})), sweepDeps: vi.fn((..._a: unknown[]) => ({})) }));
vi.mock('@/lib/agent/watches/repository', () => ({ makeWatchRepository: () => ({ markDue: h.markDue }) }));
vi.mock('./run-agent-watches', () => ({ runAgentWatchesSweep: h.sweep, makeWatchSweepDeps: h.sweepDeps }));

import { defaultEventDispatchDeps, EVENT_DISPATCH_LOCK_MS } from './event-watch-dispatch';

beforeEach(() => vi.clearAllMocks());

describe('defaultEventDispatchDeps.run', () => {
  it('marks every matched watch due and runs only the fast ones, with the short lock and the deadline', async () => {
    await defaultEventDispatchDeps().run('t1', { due: ['a', 'b'], immediate: ['a'], deadline: 123 });
    expect(h.markDue).toHaveBeenCalledWith(['a', 'b'], expect.any(Date));
    expect(h.sweepDeps).toHaveBeenCalledWith('t1', { deadline: 123 });
    expect(h.sweep).toHaveBeenCalledWith(expect.anything(), undefined, { ids: ['a'], lockMs: EVENT_DISPATCH_LOCK_MS, deadline: 123 });
    expect(EVENT_DISPATCH_LOCK_MS).toBe(60_000);
  });

  it('leaves slow watches to the cron sweep', async () => {
    await defaultEventDispatchDeps().run('t1', { due: ['b'], immediate: [], deadline: 123 });
    expect(h.markDue).toHaveBeenCalledWith(['b'], expect.any(Date));
    expect(h.sweep).not.toHaveBeenCalled();
  });
});
