import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  execute: vi.fn(async (..._args: unknown[]) => 1),
  query: vi.fn(async (..._args: unknown[]) => [] as unknown[]),
  disposed: 0,
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({ $executeRawUnsafe: h.execute, $queryRawUnsafe: h.query }),
  runWithRequestDb: (fn: () => unknown) => fn(),
  disposeRequestDb: async () => {
    h.disposed += 1;
  },
}));

import { runWithContext } from '@/lib/tenant/context';
import {
  classifyNotFound,
  countStorefrontNotFound,
  hourStartOf,
  listNotFoundHits,
  maskQuery,
} from './not-found-counter';

function req(path: string, asn?: number): { request: Request; url: URL } {
  const url = new URL(`https://shop.test/storefront${path}`);
  const request = new Request(url, { headers: { host: 'shop.test' } });
  if (asn !== undefined) (request as unknown as { cf: unknown }).cf = { asn };
  return { request, url };
}

function count(path: string, opts: { asn?: number; untracked?: boolean; waitUntil?: (p: Promise<unknown>) => void } = {}) {
  const { request, url } = req(path, opts.asn);
  const locals = opts.waitUntil ? { cfContext: { waitUntil: opts.waitUntil } } : {};
  return runWithContext({ tenantId: 't1', principal: null }, () =>
    countStorefrontNotFound(locals, { request, url, host: 'shop.test', untracked: opts.untracked ?? false }),
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  h.execute.mockClear();
  h.query.mockClear();
  h.disposed = 0;
});

describe('classifyNotFound', () => {
  it('counts a plain missing slug with the public path', () => {
    const { request, url } = req('/old-lp');
    expect(classifyNotFound(request, url, 'shop.test')).toEqual({
      host: 'shop.test',
      path: '/old-lp',
      adHit: false,
      crawler: false,
      sampleQuery: null,
    });
  });

  it('counts .html paths and nested slugs', () => {
    for (const p of ['/offer.html', '/a/b/c', '/']) {
      const { request, url } = req(p);
      expect(classifyNotFound(request, url, 'shop.test')?.path).toBe(p);
    }
  });

  it('normalises case, trailing and duplicate slashes and percent-encoding to one path', () => {
    for (const p of ['/Old-LP', '/old-lp/', '/old%2Dlp', '//old-lp//', '/OLD%2dLP/']) {
      const { request, url } = req(p);
      expect(classifyNotFound(request, url, 'shop.test')?.path, p).toBe('/old-lp');
    }
    const root = req('/');
    expect(classifyNotFound(root.request, root.url, 'shop.test')?.path).toBe('/');
    const bad = req('/a%E0%A4%A');
    expect(classifyNotFound(bad.request, bad.url, 'shop.test')?.path).toBe('/a%e0%a4%a');
    const hidden = req('/%2Eenv');
    expect(classifyNotFound(hidden.request, hidden.url, 'shop.test')).toBeNull();
  });

  it('matches ad parameters regardless of case', () => {
    const { request, url } = req('/old-lp?FBCLID=abc');
    expect(classifyNotFound(request, url, 'shop.test')).toMatchObject({ adHit: true, sampleQuery: 'FBCLID=***' });
  });

  it('skips scanner paths and file requests', () => {
    for (const p of [
      '/wp-login.php',
      '/wp-admin/install',
      '/blog/wp-includes/x',
      '/.env',
      '/.env.production',
      '/.git/config',
      '/.gitignore',
      '/cgi-bin/test',
      '/cgi-bin',
      '/index.php/foo',
      '/xmlrpc.php',
      '/favicon.ico',
      '/assets/app.js',
      '/sitemap.xml',
      `/${'a'.repeat(300)}`,
    ]) {
      const { request, url } = req(p);
      expect(classifyNotFound(request, url, 'shop.test'), p).toBeNull();
    }
  });

  it('marks ad hits from click ids and campaign parameters', () => {
    for (const q of ['fbclid=abc', 'gclid=x', 'gbraid=x', 'wbraid=x', 'ttclid=x', 'msclkid=x', 'utm_source=facebook', 'campaign_id=1', 'ad_id=2']) {
      const { request, url } = req(`/old-lp?${q}`);
      expect(classifyNotFound(request, url, 'shop.test')?.adHit, q).toBe(true);
    }
    const { request, url } = req('/old-lp?utm_medium=email&ref=x');
    expect(classifyNotFound(request, url, 'shop.test')?.adHit).toBe(false);
  });

  it('flags requests from crawler and datacenter networks', () => {
    const meta = req('/old-lp?fbclid=abc', 32934);
    expect(classifyNotFound(meta.request, meta.url, 'shop.test')).toMatchObject({ adHit: true, crawler: true });
    const carrier = req('/old-lp?fbclid=abc', 7922);
    expect(classifyNotFound(carrier.request, carrier.url, 'shop.test')).toMatchObject({ adHit: true, crawler: false });
  });
});

describe('maskQuery', () => {
  it('masks click id values and keeps the rest', () => {
    const q = maskQuery(new URLSearchParams('fbclid=IwAR123&utm_source=fb&gclid=Cj0&campaign_id=42'));
    expect(q).toBe('fbclid=***&utm_source=fb&gclid=***&campaign_id=42');
    expect(q).not.toContain('IwAR123');
  });

  it('masks values that look like an email', () => {
    expect(maskQuery(new URLSearchParams('email=a%40b.com&x=1'))).toBe('email=***&x=1');
  });

  it('returns null for an empty query and caps the length', () => {
    expect(maskQuery(new URLSearchParams(''))).toBeNull();
    expect(maskQuery(new URLSearchParams(`x=${'a'.repeat(2000)}`))!.length).toBe(500);
  });
});

describe('hourStartOf', () => {
  it('truncates to the UTC hour', () => {
    expect(hourStartOf(new Date('2026-12-03T10:42:13.500Z')).toISOString()).toBe('2026-12-03T10:00:00.000Z');
  });
});

describe('countStorefrontNotFound', () => {
  it('upserts one hourly row per counted request after the response', async () => {
    const deferred: Promise<unknown>[] = [];
    count('/old-lp?fbclid=IwAR123&utm_source=fb', { waitUntil: (p) => deferred.push(p) });
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(h.execute).toHaveBeenCalledTimes(1);
    const [sql, ...params] = h.execute.mock.calls[0]!;
    expect(sql).toMatch(/INSERT INTO "storefront_not_found"/);
    expect(sql).toMatch(/LIMIT 200/);
    expect(sql).toMatch(/'\(other\)'/);
    expect(sql).toMatch(/ON CONFLICT \("tenantId", "hourStart", "host", "path"\) DO UPDATE/);
    expect(sql).toMatch(/"hits" = t\."hits" \+ 1/);
    const [, tenantId, hourStart, host, path, adHits, crawlerAdHits, lastSeenAt, sampleQuery] = params as any[];
    expect(tenantId).toBe('t1');
    expect((hourStart as Date).getTime() % 3_600_000).toBe(0);
    expect([host, path, adHits, crawlerAdHits]).toEqual(['shop.test', '/old-lp', 1, 0]);
    expect(lastSeenAt).toBeInstanceOf(Date);
    expect(sampleQuery).toBe('fbclid=***&utm_source=fb');
    expect(h.disposed).toBe(1);
  });

  it('counts crawler ad hits apart from real ad hits', async () => {
    count('/old-lp?fbclid=abc', { asn: 32934 });
    await flush();
    const params = h.execute.mock.calls[0]!.slice(1) as any[];
    expect([params[5], params[6]]).toEqual([0, 1]);
  });

  it('writes nothing for a scanner hammering /wp-login.php', async () => {
    for (let i = 0; i < 1000; i++) count('/wp-login.php');
    await flush();
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('does not count signed probes or other untracked requests', async () => {
    count('/old-lp?fbclid=abc', { untracked: true });
    await flush();
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('writes with the module client on Node (no waitUntil)', async () => {
    count('/old-lp');
    await flush();
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.disposed).toBe(0);
  });

  it('never throws into the response when the write fails', async () => {
    h.execute.mockRejectedValueOnce(new Error('db down'));
    const deferred: Promise<unknown>[] = [];
    expect(() => count('/old-lp', { waitUntil: (p) => deferred.push(p) })).not.toThrow();
    await expect(Promise.all(deferred)).resolves.toBeDefined();
  });

  it('skips when there is no tenant context', async () => {
    const { request, url } = req('/old-lp');
    countStorefrontNotFound({}, { request, url, host: 'shop.test', untracked: false });
    await flush();
    expect(h.execute).not.toHaveBeenCalled();
  });
});

describe('listNotFoundHits', () => {
  it('aggregates the window from the hour bucket that contains its start', async () => {
    h.query.mockResolvedValueOnce([
      { host: 'shop.test', path: '/old-lp', hits: '5', adHits: '3', crawlerAdHits: '1', lastSeenAt: new Date('2026-12-03T10:05:00Z'), sampleQuery: 'fbclid=***' },
    ]);
    const since = new Date('2026-12-03T09:30:00Z');
    const rows = await listNotFoundHits('t1', { since, adOnly: true, host: 'Shop.Test', limit: 100 });
    expect(rows).toEqual([
      { host: 'shop.test', path: '/old-lp', hits: 5, adHits: 3, crawlerAdHits: 1, lastSeenAt: '2026-12-03T10:05:00.000Z', sampleQuery: 'fbclid=***' },
    ]);
    const [sql, ...params] = h.query.mock.calls[0]!;
    expect(sql).toMatch(/"tenantId" = \$1/);
    expect(sql).toMatch(/"hourStart" >= \$2/);
    expect(sql).toMatch(/HAVING max\("lastSeenAt"\) >= \$3 AND sum\("adHits"\) \+ sum\("crawlerAdHits"\) > 0/);
    expect(sql).toMatch(/ORDER BY "adHits" DESC, "crawlerAdHits" DESC, "hits" DESC/);
    expect(params).toEqual(['t1', new Date('2026-12-03T09:00:00Z'), since, 100, 'shop.test']);
  });

  it('lists every missing path when adOnly is off', async () => {
    await listNotFoundHits('t1', { since: new Date('2026-12-03T09:30:00Z'), adOnly: false, limit: 10 });
    const [sql, ...params] = h.query.mock.calls[0]!;
    expect(sql).not.toMatch(/sum\("adHits"\) \+ sum/);
    expect(sql).not.toMatch(/"host" = \$5/);
    expect(params).toHaveLength(4);
  });
});
