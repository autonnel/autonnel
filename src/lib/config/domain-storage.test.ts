import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  globalS3: undefined as unknown,
  globalStatic: undefined as string | undefined,
  primary: null as { host: string } | null,
  pageDomain: null as unknown,
  page: { tenantId: 't1' } as unknown,
  pageDomainArgs: [] as unknown[],
}));

vi.mock('./get-config', () => ({ getConfig: async () => state.globalS3 }));
vi.mock('./keys', () => ({ getDefaultCdnUrl: async () => state.globalStatic }));
vi.mock('@/lib/tenant/context', () => ({
  getCurrentTenantId: () => 't1',
  tryGetTenantId: () => undefined,
  runWithTenant: (_t: string, fn: () => unknown) => fn(),
}));
vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    domain: { findFirst: async () => state.primary },
    page: { findUnique: async () => state.page },
    pageDomain: {
      findFirst: async (args: unknown) => {
        state.pageDomainArgs.push(args);
        return state.pageDomain;
      },
    },
  }),
}));

import { resolveDomainStorage } from './domain-storage';
import { getStorageContextByPage } from './storage';

const full = { endpoint: 'https://e', region: 'auto', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };
const own = { ...full, bucket: 'own' };

beforeEach(() => {
  state.globalS3 = full;
  state.globalStatic = undefined;
  state.primary = { host: 'shop.example.com' };
  state.pageDomain = null;
  state.page = { tenantId: 't1' };
  state.pageDomainArgs = [];
});

describe('resolveDomainStorage', () => {
  it('defaults to global storage and static.<root>', async () => {
    const r = await resolveDomainStorage({ host: 'www.a.com', staticSubdomain: null, storage: null });
    expect(r.s3Config).toEqual(full);
    expect(r.staticBase).toBe('https://static.a.com');
  });

  it('uses the domain static subdomain label', async () => {
    const r = await resolveDomainStorage({ host: 'www.a.com', staticSubdomain: 'cdn', storage: null });
    expect(r.staticBase).toBe('https://cdn.a.com');
  });

  it('accepts full host and URL forms', async () => {
    const h = await resolveDomainStorage({ host: 'a.com', staticSubdomain: 'files.b.net', storage: null });
    expect(h.staticBase).toBe('https://files.b.net');
    const u = await resolveDomainStorage({ host: 'a.com', staticSubdomain: 'https://x.b.net/', storage: null });
    expect(u.staticBase).toBe('https://x.b.net');
  });

  it('falls back to the global static setting before static', async () => {
    state.globalStatic = 'assets';
    const r = await resolveDomainStorage({ host: 'www.a.com', staticSubdomain: null, storage: null });
    expect(r.staticBase).toBe('https://assets.a.com');
  });

  it('rebases a global static host on the primary root onto the domain root', async () => {
    state.globalStatic = 'static.example.com';
    const other = await resolveDomainStorage({ host: 'www.a.com', staticSubdomain: null, storage: null });
    expect(other.staticBase).toBe('https://static.a.com');
    const own = await resolveDomainStorage({ host: 'shop.example.com', staticSubdomain: null, storage: null });
    expect(own.staticBase).toBe('https://static.example.com');
    state.globalStatic = 'https://cdn.example.com';
    expect((await resolveDomainStorage({ host: 'a.com', staticSubdomain: null, storage: null })).staticBase).toBe('https://cdn.a.com');
  });

  it('keeps a global static host outside the primary root', async () => {
    state.globalStatic = 'files.cdn.net';
    const r = await resolveDomainStorage({ host: 'www.a.com', staticSubdomain: null, storage: null });
    expect(r.staticBase).toBe('https://files.cdn.net');
  });

  it('uses own complete storage', async () => {
    const r = await resolveDomainStorage({ host: 'a.com', staticSubdomain: 'cdn', storage: own });
    expect(r.s3Config).toEqual(own);
  });

  it('treats incomplete own storage as global', async () => {
    const r = await resolveDomainStorage({
      host: 'a.com',
      staticSubdomain: null,
      storage: { ...own, secretAccessKey: '' },
    });
    expect(r.s3Config).toEqual(full);
  });

  it('null domain uses global storage and the tenant primary host', async () => {
    const r = await resolveDomainStorage(null);
    expect(r.s3Config).toEqual(full);
    expect(r.staticBase).toBe('https://static.example.com');
  });

  it('null domain without primary yields an empty base', async () => {
    state.primary = null;
    const r = await resolveDomainStorage(null);
    expect(r.staticBase).toBe('');
  });
});

describe('getStorageContextByPage', () => {
  it('resolves through the default domain', async () => {
    state.pageDomain = { domain: { host: 'www.a.com', staticSubdomain: 'cdn', storage: own } };
    const ctx = await getStorageContextByPage('p1');
    expect(ctx?.s3Config).toEqual(own);
    expect(ctx?.staticBase).toBe('https://cdn.a.com');
    expect(ctx?.primaryDomain).toBe('www.a.com');
  });

  it('reads the default link in a deterministic order', async () => {
    await getStorageContextByPage('p1');
    expect(state.pageDomainArgs[0]).toMatchObject({
      where: { pageId: 'p1', isDefault: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('uses relative URLs for a default domain on a platform subdomain', async () => {
    state.pageDomain = { domain: { host: 'x.lxian981.workers.dev', staticSubdomain: null, storage: null } };
    const ctx = await getStorageContextByPage('p1');
    expect(ctx?.staticBase).toBe('');
  });

  it('pages without domains use global storage and primary', async () => {
    const ctx = await getStorageContextByPage('p1');
    expect(ctx?.s3Config).toEqual(full);
    expect(ctx?.staticBase).toBe('https://static.example.com');
  });

  it('returns null for an unknown page', async () => {
    state.page = null;
    expect(await getStorageContextByPage('x')).toBeNull();
  });
});
