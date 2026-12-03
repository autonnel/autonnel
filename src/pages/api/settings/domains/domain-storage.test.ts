import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  updateStorage: vi.fn(),
  resolve: vi.fn(),
  verify: vi.fn(),
}));

vi.mock('@/composition/make-site-config', () => ({
  makeSiteConfig: () => ({ domains: { list: mocks.list, updateStorage: mocks.updateStorage } }),
}));
vi.mock('@/lib/config/domain-storage', () => ({ resolveDomainStorage: mocks.resolve }));
vi.mock('@/lib/storage/verify-storage', () => ({ verifyStorageConfig: mocks.verify }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

import { PUT } from './[id]/storage';
import { GET } from './index';
import { Domain } from '@/modules/site-config/domain/domain';

const storedStorage = { endpoint: 'https://s3.example.com', region: 'auto', bucket: 'b', accessKeyId: 'AKID', secretAccessKey: 'supersecretvalue1234' };
const domain = (extra: Record<string, unknown> = {}) =>
  Domain.rehydrate({ id: 'd1', tenantId: 't', host: 'shop.example.com', isPrimary: true, ...extra });

const put = (body: unknown) =>
  (PUT as any)({
    request: new Request('http://x/api/settings/domains/d1/storage', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { id: 'd1' },
    locals: {},
  }) as Promise<Response>;

const input = { endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'AKID', secretAccessKey: 'newsecret' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockResolvedValue([domain({ storage: storedStorage })]);
  mocks.resolve.mockResolvedValue({ staticBase: 'https://static.example.com' });
  mocks.verify.mockResolvedValue({ ok: true, detail: {} });
  mocks.updateStorage.mockImplementation(async (_id, v) => domain(v));
});

describe('PUT /api/settings/domains/:id/storage', () => {
  it('rejects storage without a resolvable static base and does not save', async () => {
    mocks.resolve.mockResolvedValue({ staticBase: '' });
    const res = await put({ staticSubdomain: null, storage: input });
    expect(res.status).toBe(400);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.updateStorage).not.toHaveBeenCalled();
  });

  it('rejects when verification fails and does not save', async () => {
    mocks.verify.mockResolvedValue({ ok: false, error: 'S3 upload failed' });
    const res = await put({ staticSubdomain: 'cdn', storage: input });
    expect(res.status).toBe(400);
    expect(mocks.updateStorage).not.toHaveBeenCalled();
  });

  it('keeps the stored secret when the input secret is masked', async () => {
    const res = await put({ staticSubdomain: 'cdn', storage: { ...input, secretAccessKey: 'supe****1234' } });
    expect(res.status).toBe(200);
    expect(mocks.verify.mock.calls[0][0].secretAccessKey).toBe('supersecretvalue1234');
    expect(mocks.updateStorage.mock.calls[0][1].storage.secretAccessKey).toBe('supersecretvalue1234');
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ host: 'shop.example.com', staticSubdomain: 'cdn' }));
    const body = (await res.json()) as any;
    expect(body.storage.secretAccessKey).toBe('supe****1234');
    expect(body.staticSubdomain).toBe('cdn');
  });

  it('rejects a masked secret when nothing is stored', async () => {
    mocks.list.mockResolvedValue([domain()]);
    const res = await put({ staticSubdomain: null, storage: { ...input, secretAccessKey: '****' } });
    expect(res.status).toBe(400);
    expect(mocks.updateStorage).not.toHaveBeenCalled();
  });

  it('clears storage without verifying', async () => {
    const res = await put({ staticSubdomain: null, storage: null });
    expect(res.status).toBe(200);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.updateStorage).toHaveBeenCalledWith('d1', { staticSubdomain: null, storage: null });
  });

  it('rejects oversized fields', async () => {
    const res = await put({ staticSubdomain: null, storage: { ...input, endpoint: 'https://' + 'a'.repeat(2050) } });
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown domain', async () => {
    mocks.list.mockResolvedValue([]);
    expect((await put({ staticSubdomain: null, storage: null })).status).toBe(404);
  });
});

describe('PUT /api/settings/domains/:id/storage staticSubdomain format', () => {
  it.each(['http://cdn.example.com', 'my cdn', 'cdn/assets', 'cdn.example.com/x', 'https://cdn.example.com?a=1'])(
    'rejects %s with 400',
    async (staticSubdomain) => {
      const res = await put({ staticSubdomain, storage: null });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/Static domain/);
      expect(mocks.updateStorage).not.toHaveBeenCalled();
    },
  );

  it.each(['cdn', 'cdn.other.net', 'https://cdn.other.net/assets'])('accepts %s', async (staticSubdomain) => {
    const res = await put({ staticSubdomain, storage: null });
    expect(res.status).toBe(200);
    expect(mocks.updateStorage).toHaveBeenCalledWith('d1', { staticSubdomain, storage: null });
  });

  it('rejects a bare label on a host without a registrable root', async () => {
    mocks.list.mockResolvedValue([domain({ host: 'x.lxian981.workers.dev' })]);
    const res = await put({ staticSubdomain: 'cdn', storage: null });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/registrable root/);
  });
});

describe('GET /api/settings/domains', () => {
  it('returns staticSubdomain and masked storage', async () => {
    mocks.list.mockResolvedValue([domain({ staticSubdomain: 'cdn', storage: storedStorage })]);
    const res = await (GET as any)({ request: new Request('http://x/api/settings/domains'), params: {}, locals: {} });
    const [row] = await res.json();
    expect(row.staticSubdomain).toBe('cdn');
    expect(row.storage.secretAccessKey).toBe('supe****1234');
    expect(JSON.stringify(row)).not.toContain('supersecretvalue1234');
  });
});
