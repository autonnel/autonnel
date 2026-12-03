import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { toTenantId } from '@/modules/shared-kernel/tenant-id';

const mocks = vi.hoisted(() => ({
  putObject: vi.fn(),
  deleteObject: vi.fn(),
  setConfig: vi.fn(),
  deleteConfig: vi.fn(),
  getConfig: vi.fn(),
  findPrimary: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({ domain: { findFirst: mocks.findPrimary } }),
}));

vi.mock('@/lib/utils/safe-url', () => ({ safeFetch: mocks.safeFetch }));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: mocks.getConfig,
  setConfig: mocks.setConfig,
  deleteConfig: mocks.deleteConfig,
}));

vi.mock('@/lib/config/keys', () => ({
  ConfigKeys: { DEFAULT_CDN_URL: { key: 'cdn.default_url' } },
}));

vi.mock('@/lib/s3', async () => {
  const actual = await vi.importActual<typeof import('@/lib/s3')>('@/lib/s3');
  return {
    ...actual,
    createS3ClientFromConfig: () => ({
      client: {
        putObject: mocks.putObject,
        deleteObject: mocks.deleteObject,
      },
    }),
  };
});

import { PUT } from '@/pages/api/settings/storage';

const principal = {
  kind: 'user' as const,
  userId: 'u1',
  tenantId: toTenantId('default'),
  permissions: PermissionSet.of([toFeatureKey('SETTINGS_STORAGE')]),
};

function run(body: unknown): Promise<Response> {
  const ctx = {
    request: new Request('https://admin.example/api/settings/storage', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: {},
    locals: {},
  };
  return runWithContext({ tenantId: toTenantId('default'), principal }, async () => (PUT as any)(ctx));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.putObject.mockResolvedValue(undefined);
  mocks.deleteObject.mockResolvedValue(undefined);
  mocks.findPrimary.mockResolvedValue(null);
});

const base = { endpoint: 'https://s3.example.com', region: 'auto', bucket: 'bucket', accessKeyId: 'key', secretAccessKey: 'secret' };

function echoUpload() {
  mocks.safeFetch.mockImplementation(async () => {
    const body = new TextDecoder().decode(mocks.putObject.mock.calls[0][1]);
    return new Response(body, { status: 200 });
  });
}

describe('PUT /api/settings/storage', () => {
  it('rejects private staticDomain verification URLs before persisting config', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await run({
      endpoint: 'https://s3.example.com',
      region: 'auto',
      bucket: 'bucket',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      staticDomain: 'http://127.0.0.1',
    });

    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });
});

describe('PUT /api/settings/storage static domain', () => {
  it.each(['http://cdn.example.com', 'static example', 'cdn.example.com/assets'])('rejects %s with 400', async (staticDomain) => {
    const res = await run({ ...base, staticDomain });
    expect(res.status).toBe(400);
    expect(mocks.putObject).not.toHaveBeenCalled();
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it('verifies static.<primary root> when the field is empty and a primary exists', async () => {
    mocks.findPrimary.mockResolvedValue({ host: 'shop.example.co.uk' });
    echoUpload();
    const res = await run({ ...base, staticDomain: '' });
    expect(res.status).toBe(200);
    expect(mocks.safeFetch.mock.calls[0][0]).toMatch(/^https:\/\/static\.example\.co\.uk\/\.autonnel-verify\//);
    expect(mocks.deleteConfig).toHaveBeenCalledWith('cdn.default_url');
  });

  it('verifies a bare label against the primary root and stores it', async () => {
    mocks.findPrimary.mockResolvedValue({ host: 'www.example.com' });
    echoUpload();
    const res = await run({ ...base, staticDomain: 'cdn' });
    expect(res.status).toBe(200);
    expect(mocks.safeFetch.mock.calls[0][0]).toMatch(/^https:\/\/cdn\.example\.com\//);
    expect(mocks.setConfig).toHaveBeenCalledWith('cdn.default_url', 'cdn');
  });

  it('skips the fetch when there is no primary domain', async () => {
    const res = await run({ ...base, staticDomain: '' });
    expect(res.status).toBe(200);
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it('skips the fetch when the primary host has no registrable root', async () => {
    mocks.findPrimary.mockResolvedValue({ host: 'x.lxian981.workers.dev' });
    const res = await run({ ...base, staticDomain: '' });
    expect(res.status).toBe(200);
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });
});
