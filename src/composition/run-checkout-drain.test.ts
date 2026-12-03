import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  orderCreated: false,
  capturedRow: null as Record<string, unknown> | null,
  materialize: vi.fn(),
  drain: vi.fn(),
  poll: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    order: { findFirst: vi.fn(async () => (state.orderCreated ? { id: 'o1' } : null)) },
    jobOutbox: { findFirst: vi.fn(async () => state.capturedRow) },
  }),
}));
vi.mock('@/composition/make-platform', () => ({ makePlatform: () => ({ pollPendingJobs: { poll: state.poll } }) }));
vi.mock('@/composition/register-job-handlers', () => ({ registerAllJobHandlers: vi.fn() }));
vi.mock('@/composition/make-event-delivery', () => ({ makeEventDelivery: vi.fn(), materializeOrder: state.materialize }));
vi.mock('@/modules/platform/infra/outbox-event-publisher', () => ({
  OutboxDrainService: class { drain = state.drain; },
}));

import { runCheckoutDrain } from './run-checkout-drain';

beforeEach(() => {
  vi.clearAllMocks();
  state.orderCreated = false;
  state.capturedRow = { eventId: 'e1', type: 'payment.captured', tenantId: 't1', occurredAt: new Date(), payload: { capturedAmountMinor: 19699 }, correlation: { saleRef: 's1' } };
  state.materialize.mockImplementation(async () => { state.orderCreated = true; });
  state.drain.mockResolvedValue(0);
  state.poll.mockResolvedValue(undefined);
});

describe('runCheckoutDrain', () => {
  it('creates only the order inline and leaves the event (postbacks, notifications) to the regular drain', async () => {
    await runCheckoutDrain('t1', 's1', {});
    expect(state.materialize).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'e1', correlation: { saleRef: 's1' } }), {});
    expect(state.drain).not.toHaveBeenCalled();
  });

  it('does nothing when the order already exists', async () => {
    state.orderCreated = true;
    await runCheckoutDrain('t1', 's1', {});
    expect(state.materialize).not.toHaveBeenCalled();
    expect(state.drain).not.toHaveBeenCalled();
  });

  it('falls back to draining this sale first when inline creation fails or the event is missing', async () => {
    state.materialize.mockRejectedValue(new Error('db'));
    state.drain.mockImplementation(async () => { state.orderCreated = true; return 1; });
    await runCheckoutDrain('t1', 's1', {});
    expect(state.drain).toHaveBeenCalledTimes(1);
    const [options] = state.drain.mock.calls[0];
    expect(options.prioritize({ payload: { saleRef: 's1' }, correlation: {} })).toBe(true);

    state.orderCreated = false;
    state.capturedRow = null;
    state.drain.mockClear();
    await runCheckoutDrain('t1', 's1', {});
    expect(state.drain).toHaveBeenCalled();
  });
});
