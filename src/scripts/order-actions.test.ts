import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ok = () => new Response(JSON.stringify({ refundTransactionId: 'rt_1', refundedAmountMinor: 500 }), { status: 200, headers: { 'content-type': 'application/json' } });

let fetchFails = false;
const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ok());

async function openOrderPage(formKey: string) {
  document.body.innerHTML = `
    <div id="order-actions" data-order-id="ord_1"></div>
    <form class="refund-form" data-intent-id="int_1" data-charge-ref="ch_1" data-currency="USD" data-refund-key="${formKey}">
      <select class="rf-kind"><option value="full">Full</option><option value="fixed">Fixed</option><option value="percentage">Pct</option></select>
      <div class="rf-fixed"><input class="rf-amount" /></div>
      <div class="rf-percentage"><input class="rf-pct" /></div>
      <textarea class="rf-reason"></textarea>
      <button type="submit" class="rf-submit">Issue refund</button>
    </form>`;
  vi.resetModules();
  await import('./order-actions');
}

async function refundFixed(amount: string) {
  const form = document.querySelector<HTMLFormElement>('form.refund-form')!;
  (form.querySelector('.rf-kind') as unknown as { value: string }).value = 'fixed';
  form.querySelector<HTMLInputElement>('.rf-amount')!.value = amount;
  const before = fetchMock.mock.calls.length;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBe(before + 1));
  await vi.waitFor(() => expect(form.querySelector<HTMLButtonElement>('.rf-submit')!.disabled).toBe(fetchFails ? false : true));
  return JSON.parse(String(fetchMock.mock.calls[before][1].body)).idempotencyKey as string;
}

beforeEach(() => {
  fetchFails = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => {
    if (fetchFails) throw new TypeError('network down');
    return ok();
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal('location', { reload: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe('refund form idempotency key', () => {
  it('differs for the same amount after the page reloads', async () => {
    await openOrderPage('page-load-1');
    const first = await refundFixed('5');
    await openOrderPage('page-load-2');
    const second = await refundFixed('5');

    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('is reused when the same refund is retried after a failure', async () => {
    fetchFails = true;
    await openOrderPage('page-load-1');
    const first = await refundFixed('5');
    const retry = await refundFixed('5');

    expect(first).toBeTruthy();
    expect(retry).toBe(first);
  });

  it('differs when the amount is changed before retrying', async () => {
    fetchFails = true;
    await openOrderPage('page-load-1');
    const first = await refundFixed('5');
    const changed = await refundFixed('6');

    expect(changed).not.toBe(first);
  });
});
