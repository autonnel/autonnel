import { describe, it, expect, vi } from 'vitest';
import { assembleResumeUrl, buildRecallResumeUrl, type ResumeLinkPrisma } from './resume-link';

describe('assembleResumeUrl', () => {
  it('builds an absolute checkout URL with anid + coupon', () => {
    const url = assembleResumeUrl({
      host: 'shop.example.com',
      funnelId: 'fn1',
      checkoutStepSlug: 'buy',
      visitorId: 'vis_1',
      coupon: 'SAVE10',
    });
    expect(url).toBe('https://shop.example.com/n/fn1/buy?anid=vis_1&coupon=SAVE10');
  });

  it('uses http for localhost and omits absent params', () => {
    const url = assembleResumeUrl({ host: 'localhost:4591', funnelId: 'fn1', checkoutStepSlug: 'buy', visitorId: null });
    expect(url).toBe('http://localhost:4591/n/fn1/buy');
  });
});

describe('buildRecallResumeUrl', () => {
  // funnelId lookup (where.funnelId) vs entry-url lookup (where.kind === 'page_view').
  const activity = (funnelId: string | null, url: string | null) => ({
    findFirst: vi.fn(async (args: { where?: { kind?: string } }) =>
      args?.where?.kind === 'page_view'
        ? { funnelId: null, url }
        : funnelId === null
          ? null
          : { funnelId, url: null },
    ),
  });

  const db = (over: Partial<ResumeLinkPrisma> = {}): ResumeLinkPrisma => ({
    order: { findFirst: vi.fn(async () => ({ attribution: { visitorId: 'vis_1' } })) },
    userActivityEvent: activity('fn1', null),
    funnel: { findUnique: vi.fn(async () => ({ steps: [{ stepSlug: 'lp', pageId: 'p_lp' }, { stepSlug: 'buy', pageId: 'p_co' }] })) },
    page: { findMany: vi.fn(async () => [{ id: 'p_lp', type: 'LANDING' }, { id: 'p_co', type: 'CHECKOUT' }]) },
    pageDomain: { findMany: vi.fn(async () => [{ createdAt: new Date(1), isDefault: false, domain: { id: 'd1', host: 'shop.example.com', isPrimary: false } }]) },
    ...over,
  });

  it('resolves saleRef -> visitorId -> funnel checkout step and includes coupon (checkout page host fallback)', async () => {
    const url = await buildRecallResumeUrl(db(), 'sale_1', { coupon: 'SAVE10' });
    expect(url).toBe('https://shop.example.com/n/fn1/buy?anid=vis_1&coupon=SAVE10');
  });

  it('prefers the entry host from the first activity event over the checkout page host', async () => {
    const url = await buildRecallResumeUrl(
      db({ userActivityEvent: activity('fn1', 'https://entry.example.com/n/fn1/lp?x=1') }),
      'sale_1',
      { coupon: 'SAVE10' },
    );
    expect(url).toBe('https://entry.example.com/n/fn1/buy?x=1&anid=vis_1&coupon=SAVE10');
  });

  it('carries the landing click ids and UTMs, but not identity, operator or old coupon params', async () => {
    const url = await buildRecallResumeUrl(
      db({ userActivityEvent: activity('fn1', 'https://entry.example.com/n/fn1/lp?fbclid=F1&utm_source=fb&anid=old&goid=g&_ad=40&_ab=1&coupon=OLD') }),
      'sale_1',
      { coupon: 'SAVE10' },
    );
    expect(url).toBe('https://entry.example.com/n/fn1/buy?fbclid=F1&utm_source=fb&anid=vis_1&coupon=SAVE10');
  });

  it('resolves an unpaid checkout (no Order yet) from the PaymentIntent snapshot by session id', async () => {
    const intentFind = vi.fn(async () => ({ checkoutSnapshot: { visitorId: 'vis_9', funnelId: 'fn1', host: 'shop-c.example.com' } }));
    const url = await buildRecallResumeUrl(
      db({
        order: { findFirst: vi.fn(async () => null) },
        paymentIntent: { findFirst: intentFind },
        userActivityEvent: activity(null, 'https://entry.example.com/n/fn1/lp?gclid=G1'),
      }),
      'sess_1',
    );
    expect(url).toBe('https://shop-c.example.com/n/fn1/buy?gclid=G1&anid=vis_9');
    expect(JSON.stringify(intentFind.mock.calls[0])).toContain('sess_1');
  });

  it('prefers the order checkout host over the entry URL and the page host', async () => {
    const url = await buildRecallResumeUrl(
      db({
        order: { findFirst: vi.fn(async () => ({ attribution: { visitorId: 'vis_1', storefrontHost: 'shop-b.example.com' } })) } as never,
        userActivityEvent: activity('fn1', 'https://entry.example.com/n/fn1/lp'),
      }),
      'sale_1',
    );
    expect(url).toBe('https://shop-b.example.com/n/fn1/buy?anid=vis_1');
  });

  it('uses the checkout page host, not the tenant primary, when no entry host exists', async () => {
    const findMany = vi.fn(async () => [
      { createdAt: new Date(2), isDefault: false, domain: { id: 'd2', host: 'b.example.com', isPrimary: false } },
      { createdAt: new Date(1), isDefault: false, domain: { id: 'd1', host: 'a.example.com', isPrimary: false } },
    ]);
    const url = await buildRecallResumeUrl(db({ pageDomain: { findMany } }), 'sale_1');
    expect(url).toBe('https://a.example.com/n/fn1/buy?anid=vis_1');
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { pageId: 'p_co' } }));
  });

  it('returns null when neither an entry host nor a checkout page host exists', async () => {
    const url = await buildRecallResumeUrl(db({ pageDomain: { findMany: vi.fn(async () => []) } }), 'sale_1');
    expect(url).toBeNull();
  });

  it('returns null when the order has no visitorId', async () => {
    const url = await buildRecallResumeUrl(
      db({ order: { findFirst: vi.fn(async () => ({ attribution: {} })) } }),
      'sale_1',
    );
    expect(url).toBeNull();
  });

  it('returns null when no activity event carries a funnel for the visitor', async () => {
    const url = await buildRecallResumeUrl(db({ userActivityEvent: activity(null, null) }), 'sale_1');
    expect(url).toBeNull();
  });

  it('returns null when the funnel has no checkout step', async () => {
    const url = await buildRecallResumeUrl(
      db({ page: { findMany: vi.fn(async () => [{ id: 'p_lp', type: 'LANDING' }, { id: 'p_co', type: 'UPSELL' }]) } }),
      'sale_1',
    );
    expect(url).toBeNull();
  });
});
