import { describe, it, expect, vi } from 'vitest';

const db = {
  page: { findFirst: vi.fn(async () => ({ id: 'p1', lockedAt: new Date() })) },
  pageAsset: { deleteMany: vi.fn(), createMany: vi.fn() },
};
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => db }));
vi.mock('@/modules/identity/published/principal', () => ({ requireFeature: vi.fn() }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class extends Error {},
}));
vi.mock('@/lib/services/site-upload', () => ({ requirePageUploadTarget: vi.fn(), buildUrlFromContext: vi.fn() }));
vi.mock('@/lib/s3', () => ({ uploadToS3WithKey: vi.fn() }));

import { DELETE } from './assets';
import { POST } from './upload-folder';

const ctx = (url: string, init?: RequestInit) =>
  ({ request: new Request(url, init), url: new URL(url), params: { pageId: 'p1' }, locals: {} }) as never;

describe('page assets on a locked page', () => {
  it('DELETE answers 423 and keeps the asset', async () => {
    const res = (await DELETE(ctx('https://h/api/page/p1/assets?assetId=a1', { method: 'DELETE' }))) as Response;
    expect(res.status).toBe(423);
    expect(db.pageAsset.deleteMany).not.toHaveBeenCalled();
  });

  it('upload-folder answers 423 before uploading', async () => {
    const res = (await POST(ctx('https://h/api/page/p1/upload-folder', { method: 'POST', body: new FormData() }))) as Response;
    expect(res.status).toBe(423);
    expect(db.pageAsset.createMany).not.toHaveBeenCalled();
  });
});
