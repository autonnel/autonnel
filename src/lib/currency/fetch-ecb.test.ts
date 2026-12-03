import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@/lib/utils/safe-url', () => ({ safeFetch: h.safeFetch }));

import { fetchEcbDaily, fetchEcbRange } from './fetch-ecb';

beforeEach(() => vi.clearAllMocks());

describe('fetchEcbDaily', () => {
  it('parses the latest ECB reference rates', async () => {
    h.safeFetch.mockResolvedValue(new Response(JSON.stringify({ amount: 1, base: 'EUR', date: '2026-11-16', rates: { USD: 1.1, GBP: 0.85 } })));
    expect(await fetchEcbDaily()).toEqual({ date: '2026-11-16', base: 'EUR', rates: { USD: 1.1, GBP: 0.85 } });
    expect(h.safeFetch.mock.calls[0][0]).toContain('api.frankfurter.dev/v1/latest');
  });

  it('throws on a non-ok response', async () => {
    h.safeFetch.mockResolvedValue(new Response('nope', { status: 503 }));
    await expect(fetchEcbDaily()).rejects.toThrow(/503/);
  });

  it('throws on a malformed payload', async () => {
    h.safeFetch.mockResolvedValue(new Response(JSON.stringify({ base: 'EUR', date: 'x', rates: {} })));
    await expect(fetchEcbDaily()).rejects.toThrow(/Unexpected/);
  });
});

describe('fetchEcbRange', () => {
  it('flattens a time series', async () => {
    h.safeFetch.mockResolvedValue(new Response(JSON.stringify({
      base: 'EUR', start_date: '2025-10-13', end_date: '2025-10-14',
      rates: { '2025-10-13': { USD: 1.05 }, '2025-10-14': { USD: 1.06 } },
    })));
    expect(await fetchEcbRange('2025-10-13', '2025-10-14')).toEqual([
      { date: '2025-10-13', base: 'EUR', rates: { USD: 1.05 } },
      { date: '2025-10-14', base: 'EUR', rates: { USD: 1.06 } },
    ]);
    expect(h.safeFetch.mock.calls[0][0]).toContain('/v1/2025-10-13..2025-10-14?base=EUR');
  });

  it('throws on an empty series', async () => {
    h.safeFetch.mockResolvedValue(new Response(JSON.stringify({ base: 'EUR', rates: {} })));
    await expect(fetchEcbRange('2025-10-13', '2025-10-14')).rejects.toThrow(/Unexpected/);
  });
});
