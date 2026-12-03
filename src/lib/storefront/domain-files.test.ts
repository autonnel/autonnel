import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/plugins/registry', () => ({
  getPublicPluginPrefixes: () => h.pluginPrefixes,
  getPublicPluginPaths: () => [],
}));

const h = vi.hoisted(() => ({ pluginPrefixes: [] as string[] }));

import { setCache, MemoryCacheAdapter, type CacheAdapter } from '@/lib/adapters/cache';
import { serveDomainFile, readDomainFileText, type DomainFilesSource } from './domain-files';
import { blobKey, indexKey, invalidateDomainFilesIndex } from './domain-files-cache';
import type { DomainFileMeta } from '@/modules/site-config/domain/domain-file';

class SpyCache implements CacheAdapter {
  store = new Map<string, unknown>();
  get = vi.fn(async (k: string) => (this.store.has(k) ? (this.store.get(k) as never) : null));
  set = vi.fn(async (k: string, v: unknown) => void this.store.set(k, v));
  delete = vi.fn(async (k: string) => void this.store.delete(k));
  deletePattern = vi.fn(async () => {});
  has = vi.fn(async (k: string) => this.store.has(k));
  acquireLock = vi.fn(async () => true);
  releaseLock = vi.fn(async () => {});
}

const enc = new TextEncoder();
type Row = DomainFileMeta & { content: Uint8Array };

function row(path: string, content: Uint8Array, contentType: string, sha256: string): Row {
  return { id: path, domainId: 'd1', path, contentType, size: content.byteLength, sha256, createdAt: new Date(), updatedAt: new Date(), content };
}

let rows: Row[];
let source: DomainFilesSource & { findDomain: ReturnType<typeof vi.fn> };
let cache: SpyCache;

const req = (path: string, init: RequestInit = {}) => new Request(`https://shop.com${path}`, init);

beforeEach(() => {
  h.pluginPrefixes = [];
  rows = [row('/ads.txt', enc.encode('google.com, pub-1'), 'text/plain; charset=utf-8', 'sha-ads')];
  source = {
    findDomain: vi.fn(async (host: string) => (host === 'shop.com' ? { id: 'd1' } : null)),
    list: vi.fn(async () => rows.map(({ content: _c, ...m }) => m)),
    read: vi.fn(async (_d: string, path: string) => {
      const r = rows.find((x) => x.path === path);
      return r ? { meta: r, content: r.content } : null;
    }),
  };
  cache = new SpyCache();
  setCache(cache);
});

describe('serveDomainFile', () => {
  it('does no lookup for page paths or non-GET methods', async () => {
    expect(await serveDomainFile(req('/landing'), 'shop.com', '/landing', source)).toBeNull();
    expect(await serveDomainFile(req('/'), 'shop.com', '/', source)).toBeNull();
    expect(await serveDomainFile(req('/ads.txt', { method: 'POST' }), 'shop.com', '/ads.txt', source)).toBeNull();
    expect(await serveDomainFile(req('/robots.txt'), 'shop.com', '/robots.txt', source)).toBeNull();
    expect(cache.get).not.toHaveBeenCalled();
    expect(source.findDomain).not.toHaveBeenCalled();
  });

  it('does not cache unknown hosts', async () => {
    expect(await serveDomainFile(req('/ads.txt'), 'evil.com', '/ads.txt', source)).toBeNull();
    expect(await serveDomainFile(req('/ads.txt'), 'evil.com', '/ads.txt', source)).toBeNull();
    expect(cache.set).not.toHaveBeenCalled();
    expect(source.findDomain).toHaveBeenCalledTimes(2);
  });

  it('serves a file with exact body and headers', async () => {
    const res = (await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source))!;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('google.com, pub-1');
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('etag')).toBe('"sha-ads"');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-length')).toBe('17');
  });

  it('answers 304 on a matching ETag and HEAD without a body', async () => {
    const notModified = (await serveDomainFile(req('/ads.txt', { headers: { 'if-none-match': '"sha-ads"' } }), 'shop.com', '/ads.txt', source))!;
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe('');
    const head = (await serveDomainFile(req('/ads.txt', { method: 'HEAD' }), 'shop.com', '/ads.txt', source))!;
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect(head.headers.get('content-length')).toBe('17');
  });

  it('round-trips binary bytes, through the blob cache too', async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    rows.push(row('/x.png', all, 'image/png', 'sha-png'));
    for (let i = 0; i < 2; i++) {
      const res = (await serveDomainFile(req('/x.png'), 'shop.com', '/x.png', source))!;
      expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(all));
    }
    expect(source.read).toHaveBeenCalledTimes(1);
  });

  it('recovers from a stale index: serves the current row and drops the index', async () => {
    await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source);
    cache.store.delete(blobKey('d1', 'sha-ads'));
    rows[0] = row('/ads.txt', enc.encode('new'), 'text/plain; charset=utf-8', 'sha-new');
    const res = (await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source))!;
    expect(await res.text()).toBe('new');
    expect(res.headers.get('etag')).toBe('"sha-new"');
    expect(cache.delete).toHaveBeenCalledWith(indexKey('default', 'shop.com'));
  });

  it('falls through and drops the index when the row is gone', async () => {
    await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source);
    cache.store.delete(blobKey('d1', 'sha-ads'));
    rows = [];
    expect(await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source)).toBeNull();
    expect(cache.delete).toHaveBeenCalledWith(indexKey('default', 'shop.com'));
  });

  it('skips a file whose path a later route now owns', async () => {
    rows.push(row('/go/aff/x.html', enc.encode('x'), 'text/html', 'sha-x'));
    h.pluginPrefixes = ['/go/aff/'];
    expect(await serveDomainFile(req('/go/aff/x.html'), 'shop.com', '/go/aff/x.html', source)).toBeNull();
  });

  it('never writes blobs into the in-process memory cache', async () => {
    const memory = new MemoryCacheAdapter();
    const set = vi.spyOn(memory, 'set');
    setCache(memory);
    await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source);
    expect(set.mock.calls.some(([k]) => String(k).startsWith('domain-files:blob:'))).toBe(false);
  });
});

describe('cache keys and invalidation', () => {
  it('scopes the host index by tenant', async () => {
    await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source);
    expect(indexKey('default', 'shop.com')).toBe('domain-files:index:default:shop.com');
    expect(cache.store.has('domain-files:index:default:shop.com')).toBe(true);
  });

  it('does not cache an index built while a write landed', async () => {
    source.list = vi.fn(async () => {
      const snapshot = rows.map(({ content: _c, ...m }) => m);
      await invalidateDomainFilesIndex('default', 'shop.com');
      return snapshot;
    });
    await serveDomainFile(req('/ads.txt'), 'shop.com', '/ads.txt', source);
    expect(cache.store.has(indexKey('default', 'shop.com'))).toBe(false);
  });
});

describe('readDomainFileText', () => {
  it('returns the text of a file or null', async () => {
    expect(await readDomainFileText('shop.com', '/ads.txt', source)).toBe('google.com, pub-1');
    expect(await readDomainFileText('shop.com', '/robots.txt', source)).toBeNull();
    expect(await readDomainFileText('evil.com', '/ads.txt', source)).toBeNull();
  });
});
