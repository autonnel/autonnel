import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  s3Config: null as unknown,
  byPage: vi.fn(),
  adapterCfg: null as unknown,
}));

vi.mock('@/lib/config/storage', () => ({
  getStorageContext: async () => ({
    s3Config: state.s3Config,
    staticDomain: 'cdn.example.com',
    primaryDomain: 'shop.example.com',
    staticBase: 'https://cdn.example.com',
  }),
  getStorageContextByPage: state.byPage,
}));
vi.mock('@/modules/ai-media/infra/storage/r2-object-storage-adapter', () => ({
  R2ObjectStorageAdapter: class {
    constructor(cfg: unknown) {
      state.adapterCfg = cfg;
    }
  },
}));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({}) }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => ({}) }));
vi.mock('@/modules/platform/infra/outbox-event-publisher', () => ({
  OutboxEventPublisher: class {
    async publish() {}
  },
}));

import { makeAiMediaUpload } from './make-ai-media-deps';
import { StorageNotConfiguredError } from '@/lib/s3';

beforeEach(() => {
  state.s3Config = null;
  state.adapterCfg = null;
  state.byPage.mockReset();
});

describe('makeAiMediaUpload', () => {
  it('fails with a named error when storage was never configured', async () => {
    await expect(makeAiMediaUpload({ locals: {} })).rejects.toBeInstanceOf(StorageNotConfiguredError);
  });

  it('builds the uploader once storage is configured', async () => {
    state.s3Config = {
      endpoint: 'https://r2.example.com',
      region: 'auto',
      bucket: 'media',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
    };
    const upload = await makeAiMediaUpload({ locals: {} });
    expect(typeof upload.store).toBe('function');
    expect(state.byPage).not.toHaveBeenCalled();
    expect((state.adapterCfg as { publicBaseUrl: string }).publicBaseUrl).toBe('https://cdn.example.com');
  });

  it('with pageId writes to the page default domain storage and static base', async () => {
    state.byPage.mockResolvedValue({
      s3Config: { endpoint: 'https://e', region: 'auto', bucket: 'own', accessKeyId: 'k', secretAccessKey: 's', keyPrefix: 'bx/' },
      staticDomain: null,
      primaryDomain: 'www.own.com',
      staticBase: 'https://static.own.com',
    });
    await makeAiMediaUpload({ locals: {} }, { pageId: 'p1' });
    expect(state.byPage).toHaveBeenCalledWith('p1');
    expect(state.adapterCfg).toMatchObject({ bucket: 'own', publicBaseUrl: 'https://static.own.com', keyPrefix: 'bx/' });
  });

  it('with an unknown pageId fails instead of falling back to global', async () => {
    state.byPage.mockResolvedValue(null);
    await expect(makeAiMediaUpload({ locals: {} }, { pageId: 'p9' })).rejects.toThrow(/page not found: p9/);
  });
});
