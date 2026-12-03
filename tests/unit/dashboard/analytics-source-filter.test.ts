import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  transactionFindMany: vi.fn(),
  queryOrderRows: vi.fn(),
  funnelFindMany: vi.fn(),
  queryVisitorCount: vi.fn(),
  queryVisitorBuckets: vi.fn(),
  queryStepVisitorCounts: vi.fn(),
  queryCustomEventCountsByStep: vi.fn(),
  queryVisitorSourceRows: vi.fn(),
  queryAttributedOrders: vi.fn(),
  queryMethodChargesByVisitor: vi.fn(),
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    transaction: { findMany: h.transactionFindMany },
    funnel: { findMany: h.funnelFindMany },
  }),
}));
vi.mock('@/lib/dashboard/funnel-stats-queries', () => ({
  queryVisitorCount: h.queryVisitorCount,
  queryVisitorBuckets: h.queryVisitorBuckets,
  queryStepVisitorCounts: h.queryStepVisitorCounts,
  queryCustomEventCountsByStep: h.queryCustomEventCountsByStep,
  queryVisitorSourceRows: h.queryVisitorSourceRows,
  queryAttributedOrders: h.queryAttributedOrders,
  queryMethodChargesByVisitor: h.queryMethodChargesByVisitor,
  queryOrderRows: h.queryOrderRows,
}));

import {
  loadSourceVisitorIds,
  loadFunnelSteps,
  loadMethodStats,
  loadAnalyticsKpi,
  loadFunnelOptions,
} from '@/lib/dashboard/analytics-data';
import { resolveAnalyticsWindow, RENDERABLE_STEP_DB_TYPES } from '@/lib/dashboard/analytics-helpers';

const window = resolveAnalyticsWindow({ range: '24h', now: new Date('2026-01-10T00:00:00Z') });

beforeEach(() => {
  vi.clearAllMocks();
  h.queryVisitorCount.mockResolvedValue(0);
  h.queryVisitorBuckets.mockResolvedValue([]);
  h.queryStepVisitorCounts.mockResolvedValue([]);
  h.queryCustomEventCountsByStep.mockResolvedValue([]);
  h.queryAttributedOrders.mockResolvedValue([]);
  h.queryMethodChargesByVisitor.mockResolvedValue([]);
  h.transactionFindMany.mockResolvedValue([]);
  h.queryOrderRows.mockResolvedValue([]);
});

describe('loadSourceVisitorIds', () => {
  it('keeps only visitors whose entry view matches the source', async () => {
    h.queryVisitorSourceRows.mockResolvedValue([
      { visitorId: 'v_fb', url: 'https://shop.test/lp?fbclid=abc', metadata: null, occurredAt: new Date() },
      { visitorId: 'v_tt', url: 'https://shop.test/lp?ttclid=xyz', metadata: null, occurredAt: new Date() },
      { visitorId: 'v_meta', url: '/lp', metadata: { clickIds: { fbclid: 'def' } }, occurredAt: new Date() },
      { visitorId: 'v_none', url: 'https://shop.test/lp', metadata: null, occurredAt: new Date() },
    ]);

    const ids = await loadSourceVisitorIds({
      funnelId: 'f1',
      source: 'FACEBOOK',
      start: window.prevStart,
      end: window.end,
    });

    expect(ids).toEqual(['v_fb', 'v_meta']);
  });

  it('resolves UNKNOWN for visitors with no source markers', async () => {
    h.queryVisitorSourceRows.mockResolvedValue([
      { visitorId: 'v_fb', url: 'https://shop.test/lp?fbclid=abc', metadata: null, occurredAt: new Date() },
      { visitorId: 'v_none', url: 'https://shop.test/lp', metadata: null, occurredAt: new Date() },
    ]);

    const ids = await loadSourceVisitorIds({
      funnelId: null,
      source: 'UNKNOWN',
      start: window.prevStart,
      end: window.end,
    });

    expect(ids).toEqual(['v_none']);
    // no funnel selected -> the source map must span non-funnel page views too
    expect(h.queryVisitorSourceRows).toHaveBeenCalledWith(null, window.prevStart, window.end, true, null, false);
  });
});

describe('visitorIds pass-through', () => {
  it('scopes funnel steps to the visitor set', async () => {
    await loadFunnelSteps({ funnelId: 'f1', window, visitorIds: ['v1', 'v2'] });
    expect(h.queryStepVisitorCounts).toHaveBeenCalledWith('f1', window.start, window.end, ['v1', 'v2'], null, false);
    expect(h.queryCustomEventCountsByStep).toHaveBeenCalledWith(
      'f1',
      window.start,
      window.end,
      ['v1', 'v2'],
      RENDERABLE_STEP_DB_TYPES,
      null,
      false,
    );
  });

  it('scopes KPI orders by attributed visitor even with no funnel selected', async () => {
    await loadAnalyticsKpi({ funnelId: null, window, visitorIds: ['v1'] });
    expect(h.queryOrderRows).not.toHaveBeenCalled();
    expect(h.queryAttributedOrders).toHaveBeenCalledWith(null, window.prevStart, window.end, {
      visitorIds: ['v1'],
      allTraffic: true,
      host: null,
      clickIdOnly: false,
    });
  });

  it('joins charges back to orders only when a visitor set is given', async () => {
    await loadMethodStats({ funnelId: null, window });
    expect(h.transactionFindMany).toHaveBeenCalled();
    expect(h.queryMethodChargesByVisitor).not.toHaveBeenCalled();

    await loadMethodStats({ funnelId: null, window, visitorIds: ['v1'] });
    expect(h.queryMethodChargesByVisitor).toHaveBeenCalledWith(window.start, window.end, ['v1'], null, false);
  });
});

describe('domain filter', () => {
  const host = 'brand-a.test';

  it('filters KPI orders and visits by host without a funnel or source', async () => {
    await loadAnalyticsKpi({ funnelId: null, window, host });
    expect(h.queryOrderRows).toHaveBeenCalledWith({ since: window.prevStart, until: window.end, host });
    expect(h.queryAttributedOrders).not.toHaveBeenCalled();
    expect(h.queryVisitorCount).toHaveBeenCalledWith(null, window.start, window.end, true, null, host, false);
    expect(h.queryVisitorBuckets).toHaveBeenCalledWith(
      null, window.start, window.bucketCount, window.bucketMs / 1000, true, null, host, false,
    );
  });

  it('joins charges to orders when only a host is given', async () => {
    await loadMethodStats({ funnelId: null, window, host });
    expect(h.transactionFindMany).not.toHaveBeenCalled();
    expect(h.queryMethodChargesByVisitor).toHaveBeenCalledWith(window.start, window.end, null, host, false);
  });

  it('narrows funnel options to the domain but keeps the selected funnel', async () => {
    h.funnelFindMany.mockResolvedValue([
      { id: 'f1', name: 'A' },
      { id: 'f2', name: 'B' },
      { id: 'f3', name: 'C' },
    ]);
    expect((await loadFunnelOptions()).map((f) => f.id)).toEqual(['f1', 'f2', 'f3']);
    expect((await loadFunnelOptions({ funnelIds: ['f2'], keep: 'f3' })).map((f) => f.id)).toEqual(['f2', 'f3']);
  });
});

describe('KPI revenue per currency', () => {
  it('reports the dominant currency and lists the others unconverted', async () => {
    const at = new Date(window.start.getTime() + 60_000);
    h.queryOrderRows.mockResolvedValue([
      { saleRef: 'a', createdAt: at, status: 'PAID', capturedTotal: 1000, currencyCode: 'USD' },
      { saleRef: 'b', createdAt: at, status: 'PAID', capturedTotal: 2000, currencyCode: 'USD' },
      { saleRef: 'c', createdAt: at, status: 'PAID', capturedTotal: 90000, currencyCode: 'JPY' },
    ]);
    const kpi = await loadAnalyticsKpi({ funnelId: null, window });
    expect(kpi.orders24h).toBe(3);
    expect(kpi.revenueCurrency).toBe('USD');
    expect(kpi.revenue24h).toBe(30);
    expect(kpi.revenueOtherCurrencies).toEqual([{ currency: 'JPY', amount: 900 }]);
    expect(kpi.revenueSparkline.reduce((s, v) => s + v, 0)).toBe(30);
  });
});
