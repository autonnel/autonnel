import { describe, it, expect, vi, beforeEach } from 'vitest';

const refund = vi.hoisted(() => vi.fn(async () => ({ refundTransactionId: 'rt_1', refundedAmountMinor: 500 })));
vi.mock('@/composition/make-payments', () => ({ makePaymentsRefund: () => ({ refund }) }));

import { POST } from '../[orderId]/refund';
import { RefundRetryMismatchError } from '@/modules/payments/domain/errors';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

function call(body: unknown) {
  const request = new Request('http://admin.test/api/order/ord_1/refund', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ctx = { request, url: new URL(request.url), params: { orderId: 'ord_1' }, locals: {} } as never;
  const principal = { kind: 'user' as const, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(['ORDERS_REFUND'].map(toFeatureKey)) };
  return runWithContext({ tenantId: 'default', principal }, () => (POST as unknown as (c: never) => Promise<Response>)(ctx)) as Promise<Response>;
}

const fiveDollars = { intentId: 'int_1', chargeRef: 'ch_1', kind: 'fixed', fixedAmountMinor: 500, currencyCode: 'USD' };

beforeEach(() => refund.mockClear());

describe('POST /api/order/:orderId/refund', () => {
  it('passes the caller idempotency key through', async () => {
    const res = await call({ ...fiveDollars, idempotencyKey: 'refund:a' });
    expect(res.status).toBe(200);
    expect(refund).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'refund:a' }));
  });

  it('rejects a refund without an idempotency key instead of deriving one from the amount', async () => {
    const res = await call(fiveDollars);
    expect(res.status).toBe(400);
    expect(refund).not.toHaveBeenCalled();
  });

  it('tells the operator to reload when a retried refund no longer matches', async () => {
    refund.mockRejectedValueOnce(new RefundRetryMismatchError());
    const res = await call({ ...fiveDollars, idempotencyKey: 'refund:a' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/reload the page/i);
  });
});
