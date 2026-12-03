import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  tenantPage: { id: 'p1' } as unknown,
  basePage: { tenantId: 'default' } as unknown,
  defaultLink: null as unknown,
  globalS3: undefined as unknown,
  uploadToS3: vi.fn(),
  uploadToS3WithKey: vi.fn(),
  uploadBase64Image: vi.fn(),
  listObjectsByPrefix: vi.fn(),
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
  audit: [] as Array<Record<string, unknown>>,
  importPage: vi.fn(),
}));

vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: Record<string, unknown>) => state.audit.push(entry),
}));
vi.mock('@/lib/services/page-import', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/page-import')>()),
  importPage: state.importPage,
}));

vi.mock('@/modules/identity/published/principal', () => ({
  requireFeature: state.requireFeature,
  getPrincipal: () => ({ userId: 'u1' }),
  ForbiddenError: state.ForbiddenError,
}));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    page: { findFirst: async () => state.tenantPage },
    pageAsset: { deleteMany: async ({ where }: any) => ({ count: where.id === 'a1' ? 1 : 0 }), createMany: async () => ({ count: 1 }) },
  }),
}));
vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    page: { findUnique: async () => state.basePage },
    pageDomain: { findFirst: async () => state.defaultLink },
    domain: { findFirst: async () => ({ host: 'shop.global.com' }) },
  }),
}));
vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string) => (key === 'storage.s3' ? state.globalS3 : undefined),
}));
vi.mock('@/lib/config/keys', async () => {
  const actual = await vi.importActual<typeof import('@/lib/config/keys')>('@/lib/config/keys');
  return { ...actual, getDefaultCdnUrl: async () => undefined };
});
vi.mock('@/lib/s3', async () => {
  const actual = await vi.importActual<typeof import('@/lib/s3')>('@/lib/s3');
  return {
    ...actual,
    uploadToS3: state.uploadToS3,
    uploadToS3WithKey: state.uploadToS3WithKey,
    uploadBase64Image: state.uploadBase64Image,
    listObjectsByPrefix: state.listObjectsByPrefix,
  };
});

import { POST as uploadAsset } from './[pageId]/upload-asset';
import { POST as uploadFolder } from './[pageId]/upload-folder';
import { GET as listAssets, DELETE as deleteAsset } from './[pageId]/assets';
import { POST as importHtml } from './[pageId]/import-html';
import { POST as aiUpload } from './ai-upload';
import { runWithTenant } from '@/lib/tenant/context';

const globalS3 = { endpoint: 'https://e', region: 'auto', bucket: 'global', accessKeyId: 'k', secretAccessKey: 's' };
const ownS3 = { ...globalS3, bucket: 'own' };

function fileForm(field = 'file') {
  const form = new FormData();
  form.append(field, new File([new Uint8Array([1, 2, 3])], 'x.png', { type: 'image/png' }));
  return form;
}

function postCtx(url: string, body: BodyInit, pageId = 'p1') {
  return {
    request: new Request(url, { method: 'POST', body }),
    params: { pageId },
    locals: {},
    url: new URL(url),
  } as never;
}

beforeEach(() => {
  state.audit.length = 0;
  state.importPage.mockReset().mockResolvedValue({ html: '<p/>', migrated: 0, tier: 'fetch' });
  state.tenantPage = { id: 'p1', name: 'Landing' };
  state.basePage = { tenantId: 'default' };
  state.defaultLink = { domain: { host: 'www.own.com', staticSubdomain: null, storage: ownS3 } };
  state.globalS3 = globalS3;
  state.requireFeature.mockReset();
  state.uploadToS3.mockReset().mockResolvedValue('pages/p1/assets/x.png');
  state.uploadToS3WithKey.mockReset().mockResolvedValue(undefined);
  state.uploadBase64Image.mockReset().mockResolvedValue('ai-chat/anon/y.png');
  state.listObjectsByPrefix.mockReset().mockResolvedValue([{ key: 'pages/p1/assets/a.png', size: 3 }]);
});

describe('page upload routes use the default domain storage', () => {
  it('upload-asset writes to the default domain bucket and returns its static URL', async () => {
    const res = await uploadAsset(postCtx('http://x/api/page/p1/upload-asset', fileForm()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: ['https://static.own.com/pages/p1/assets/x.png'] });
    expect(state.uploadToS3.mock.calls[0][4]).toEqual(ownS3);
  });

  it('upload-asset on a page without domains uses global storage and the tenant primary', async () => {
    state.defaultLink = null;
    const res = await uploadAsset(postCtx('http://x/api/page/p1/upload-asset', fileForm()));
    expect(await res.json()).toEqual({ data: ['https://static.global.com/pages/p1/assets/x.png'] });
    expect(state.uploadToS3.mock.calls[0][4]).toEqual(globalS3);
  });

  it('upload-asset on an unknown page returns 404 without uploading', async () => {
    state.tenantPage = null;
    const res = await uploadAsset(postCtx('http://x/api/page/p9/upload-asset', fileForm(), 'p9'));
    expect(res.status).toBe(404);
    expect(state.uploadToS3).not.toHaveBeenCalled();
  });

  it('upload-asset without PAGES returns 403 without uploading', async () => {
    state.requireFeature.mockImplementation(() => {
      throw new state.ForbiddenError('missing feature PAGES');
    });
    const res = await uploadAsset(postCtx('http://x/api/page/p1/upload-asset', fileForm()));
    expect(res.status).toBe(403);
    expect(state.uploadToS3).not.toHaveBeenCalled();
  });

  it('upload-folder writes to the default domain bucket', async () => {
    const form = fileForm('files');
    form.append('paths', 'img/x.png');
    const res = await uploadFolder(postCtx('http://x/api/page/p1/upload-folder', form));
    const body = (await res.json()) as { uploaded: Array<{ url: string }> };
    expect(body.uploaded[0].url).toBe('https://static.own.com/pages/p1/assets/img/x.png');
    expect(state.uploadToS3WithKey.mock.calls[0][3]).toEqual(ownS3);
  });

  it('assets lists from the default domain bucket with its static URL', async () => {
    const res = await listAssets({
      request: new Request('http://x/api/page/p1/assets'),
      params: { pageId: 'p1' },
      locals: {},
      url: new URL('http://x/api/page/p1/assets'),
    } as never);
    const body = (await res.json()) as { assets: Array<{ src: string }> };
    expect(body.assets[0].src).toBe('https://static.own.com/pages/p1/assets/a.png');
    expect(state.listObjectsByPrefix.mock.calls[0][1]).toEqual(ownS3);
  });
});

describe('POST /api/page/ai-upload', () => {
  const image = { base64: 'data:image/png;base64,aGVsbG8=', fileName: 'y.png' };

  it('with pageId uses the page default domain storage', async () => {
    const res = await aiUpload(postCtx('http://x/api/page/ai-upload', JSON.stringify({ images: [image], pageId: 'p1' })));
    const body = (await res.json()) as { images: Array<{ url: string }> };
    expect(body.images[0].url).toBe('https://static.own.com/ai-chat/anon/y.png');
    expect(state.uploadBase64Image.mock.calls[0][2]).toEqual(ownS3);
  });

  it('without pageId stays on global storage', async () => {
    const res = await aiUpload(postCtx('http://x/api/page/ai-upload', JSON.stringify({ images: [image] })));
    const body = (await res.json()) as { images: Array<{ url: string }> };
    expect(body.images[0].url).toBe('https://static.global.com/ai-chat/anon/y.png');
    expect(state.uploadBase64Image.mock.calls[0][2]).toEqual(globalS3);
  });

  it('with an unknown pageId returns 404', async () => {
    state.tenantPage = null;
    const res = await aiUpload(postCtx('http://x/api/page/ai-upload', JSON.stringify({ images: [image], pageId: 'p9' })));
    expect(res.status).toBe(404);
    expect(state.uploadBase64Image).not.toHaveBeenCalled();
  });
});

describe('getStorageContextByPage tenant guard', () => {
  it('returns null for a page owned by another tenant', async () => {
    const { getStorageContextByPage } = await import('@/lib/config/storage');
    state.basePage = { tenantId: 'other' };
    const ctx = await runWithTenant('default', () => getStorageContextByPage('p1'));
    expect(ctx).toBeNull();
  });
});

describe('page asset routes record page.content_saved', () => {
  const saved = (change: Record<string, unknown>) =>
    expect.objectContaining({ action: 'page.content_saved', entityType: 'page', entityId: 'p1', entityLabel: 'Landing', coalesce: true, changes: [change], context: { pageIds: ['p1'] } });

  it('upload-asset', async () => {
    await uploadAsset(postCtx('http://x/api/page/p1/upload-asset', fileForm()));
    expect(state.audit).toEqual([saved({ field: 'assetUploaded', before: null, after: 'https://static.own.com/pages/p1/assets/x.png' })]);
  });

  it('upload-folder', async () => {
    const form = fileForm('files');
    form.append('paths', 'img/x.png');
    await uploadFolder(postCtx('http://x/api/page/p1/upload-folder', form));
    expect(state.audit).toEqual([saved({ field: 'assetsUploaded', before: null, after: 'img/x.png' })]);
  });

  it('import-html', async () => {
    await importHtml(postCtx('http://x/api/page/p1/import-html', JSON.stringify({ url: 'https://src.example/lp' })));
    expect(state.audit).toEqual([saved({ field: 'importedFrom', before: null, after: 'https://src.example/lp' })]);
  });

  it('asset delete', async () => {
    const del = (assetId: string) =>
      deleteAsset({
        request: new Request(`http://x/api/page/p1/assets?assetId=${assetId}`, { method: 'DELETE' }),
        params: { pageId: 'p1' },
        locals: {},
        url: new URL(`http://x/api/page/p1/assets?assetId=${assetId}`),
      } as never);
    await del('missing');
    expect(state.audit).toEqual([]);
    await del('a1');
    expect(state.audit).toEqual([saved({ field: 'assetDeleted', before: 'a1', after: null })]);
  });

  it('nothing when the page or upload fails', async () => {
    state.importPage.mockRejectedValue(new Error('boom'));
    await importHtml(postCtx('http://x/api/page/p1/import-html', JSON.stringify({ url: 'https://src.example/lp' })));
    state.tenantPage = null;
    await uploadAsset(postCtx('http://x/api/page/p9/upload-asset', fileForm(), 'p9'));
    expect(state.audit).toEqual([]);
  });
});
