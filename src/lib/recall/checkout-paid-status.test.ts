import { describe, it, expect } from 'vitest';
import { checkoutPaidStatus } from './checkout-paid-status';

describe('checkoutPaidStatus', () => {
  it('treats a session as paid when any of its sales went through', () => {
    expect(checkoutPaidStatus('sess', [
      { saleRef: 's1', status: 'FAILED' },
      { saleRef: 's2', status: 'CAPTURED' },
    ])).toEqual({ paid: true, voided: false });
    expect(checkoutPaidStatus('sess', [{ saleRef: 's1', status: 'AUTHORIZED' }]).paid).toBe(true);
  });

  it('never voids a session because a payment attempt failed', () => {
    expect(checkoutPaidStatus('sess', [
      { saleRef: 's1', status: 'FAILED' },
      { saleRef: 's2', status: 'CANCELED' },
    ])).toEqual({ paid: false, voided: false });
    expect(checkoutPaidStatus('sess', [{ saleRef: 's1', status: 'REQUIRES_PAYMENT' }])).toEqual({ paid: false, voided: false });
  });

  it('keeps sale-level void semantics for a saleRef', () => {
    expect(checkoutPaidStatus('s1', [{ saleRef: 's1', status: 'CANCELED' }])).toEqual({ paid: false, voided: true });
    expect(checkoutPaidStatus('s1', [])).toEqual({ paid: false, voided: false });
  });
});
