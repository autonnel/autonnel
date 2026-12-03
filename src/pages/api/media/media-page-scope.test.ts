import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  PageNotFoundError: class PageNotFoundError extends Error {},
  ForbiddenError: class ForbiddenError extends Error {},
  principal: { userId: 'u1' } as unknown,
  tenantPage: { id: 'p1' } as unknown,
  requireFeature: vi.fn(),
  makeAiMediaUpload: vi.fn(),
  store: vi.fn(),
  enqueueMediaGeneration: vi.fn(),
}));

vi.mock('@/modules/identity/published/principal', () => ({
  requireFeature: state.requireFeature,
  getPrincipal: () => state.principal,
  ForbiddenError: state.ForbiddenError,
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ page: { findFirst: async () => state.tenantPage } }),
}));
vi.mock('@/composition/make-ai-media-deps', () => ({
  makeAiMediaUpload: state.makeAiMediaUpload,
  PageNotFoundError: state.PageNotFoundError,
}));
vi.mock('@/composition/make-media-generation', () => ({
  enqueueMediaGeneration: state.enqueueMediaGeneration,
  isMediaModelConfigured: async () => true,
  readMediaJob: async () => null,
}));

import { POST as upload } from './upload';
import { POST as generate } from './generate';

function uploadCtx(pageId?: string) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array([1])], 'a.png', { type: 'image/png' }));
  if (pageId) form.append('pageId', pageId);
  return { request: new Request('http://x/api/media/upload', { method: 'POST', body: form }), locals: {} } as never;
}

function generateCtx(body: Record<string, unknown>) {
  return {
    request: new Request('http://x/api/media/generate', { method: 'POST', body: JSON.stringify(body) }),
    locals: {},
  } as never;
}

beforeEach(() => {
  state.tenantPage = { id: 'p1' };
  state.principal = { userId: 'u1' };
  state.requireFeature.mockReset();
  state.store.mockReset().mockResolvedValue({ assetId: 'a1', url: 'https://static.own.com/m/a.png' });
  state.makeAiMediaUpload.mockReset().mockResolvedValue({ store: state.store });
  state.enqueueMediaGeneration.mockReset().mockResolvedValue({ id: 'job1' });
});

describe('POST /api/media/upload', () => {
  it('with pageId requires PAGES and resolves storage by page', async () => {
    const res = await upload(uploadCtx('p1'));
    expect(res.status).toBe(200);
    expect(state.requireFeature).toHaveBeenCalledWith('PAGES');
    expect(state.makeAiMediaUpload.mock.calls[0][1]).toEqual({ pageId: 'p1' });
  });

  it('without pageId stays global', async () => {
    await upload(uploadCtx());
    expect(state.makeAiMediaUpload.mock.calls[0][1]).toEqual({});
  });

  it('does not require SETTINGS_LLM, so page editors without LLM settings can upload', async () => {
    state.requireFeature.mockImplementation((f: string) => {
      if (f === 'SETTINGS_LLM') throw new state.ForbiddenError('missing feature SETTINGS_LLM');
    });
    const res = await upload(uploadCtx('p1'));
    expect(res.status).toBe(200);
    expect(state.requireFeature).toHaveBeenCalledWith('PAGES');
  });

  it('returns 403 when the user lacks PAGES for a page-scoped upload', async () => {
    state.requireFeature.mockImplementation((f: string) => {
      if (f === 'PAGES') throw new state.ForbiddenError('missing feature PAGES');
    });
    const res = await upload(uploadCtx('p1'));
    expect(res.status).toBe(403);
    expect(state.makeAiMediaUpload).not.toHaveBeenCalled();
  });

  it('returns 401 without a principal', async () => {
    state.principal = null;
    state.requireFeature.mockImplementation(() => {
      throw new state.ForbiddenError('no principal');
    });
    expect((await upload(uploadCtx())).status).toBe(401);
  });

  it('unknown or other-tenant pageId returns 404 without storing', async () => {
    state.tenantPage = null;
    const res = await upload(uploadCtx('p9'));
    expect(res.status).toBe(404);
    expect(state.makeAiMediaUpload).not.toHaveBeenCalled();
  });
});

describe('POST /api/media/generate', () => {
  it('carries pageId into the job input and requires PAGES', async () => {
    const res = await generate(generateCtx({ prompt: 'cat', pageId: 'p1' }));
    expect(res.status).toBe(200);
    expect(state.requireFeature).toHaveBeenCalledWith('PAGES');
    expect(state.enqueueMediaGeneration.mock.calls[0][1]).toMatchObject({ pageId: 'p1' });
  });

  it('without pageId enqueues without one', async () => {
    await generate(generateCtx({ prompt: 'cat' }));
    expect(state.enqueueMediaGeneration.mock.calls[0][1].pageId).toBeUndefined();
    expect(state.requireFeature).not.toHaveBeenCalledWith('PAGES');
  });

  it('unknown pageId returns 404', async () => {
    state.tenantPage = null;
    const res = await generate(generateCtx({ prompt: 'cat', pageId: 'p9' }));
    expect(res.status).toBe(404);
    expect(state.enqueueMediaGeneration).not.toHaveBeenCalled();
  });
});

describe('POST /api/media/upload page resolution failure', () => {
  it('maps PageNotFoundError from the uploader to 404', async () => {
    state.makeAiMediaUpload.mockRejectedValue(new state.PageNotFoundError('p1'));
    const res = await upload(uploadCtx('p1'));
    expect(res.status).toBe(404);
  });
});
