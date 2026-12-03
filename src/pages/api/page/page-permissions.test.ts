import { describe, it, expect, vi, beforeEach } from 'vitest';

// pages.create / pages.delete are enforced by the endpoints themselves, not only by hiding buttons.
const h = vi.hoisted(() => ({
  perms: new Set<string>(),
  create: vi.fn(),
  copy: vi.fn(),
  del: vi.fn(),
}));

vi.mock('@/composition/make-authoring', () => ({
  makeAuthoring: () => ({ pageDashboard: { create: h.create, copy: h.copy, delete: h.del } }),
}));
vi.mock('@/composition/authoring-runtime', () => ({ authoringDepsFromLocals: () => ({}) }));
vi.mock('@/modules/identity/application/principal-resolution', () => {
  class ForbiddenError extends Error {}
  return {
    requireFeature: (key: string) => {
      if (!h.perms.has(key)) throw new ForbiddenError(key);
    },
    getPrincipal: () => null,
    ForbiddenError,
  };
});
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

import { POST as CREATE } from './index';
import { POST as COPY } from './copy';
import { DELETE } from './[pageId]';

const post = (url: string, body: unknown) =>
  ({ request: new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), params: {}, locals: {} }) as never;
const del = () => ({ request: new Request('http://x/api/page/p1', { method: 'DELETE' }), params: { pageId: 'p1' }, locals: {} }) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('page endpoints enforce the page sub-permissions', () => {
  it('create and copy need PAGES_CREATE on top of PAGES', async () => {
    h.perms = new Set(['PAGES', 'PAGES_DELETE']);
    expect((await CREATE(post('http://x/api/page', { name: 'A', slug: 'a', type: 'custom' }))).status).toBe(403);
    expect((await COPY(post('http://x/api/page/copy', { sourcePageId: 'p1' }))).status).toBe(403);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.copy).not.toHaveBeenCalled();
  });

  it('delete needs PAGES_DELETE on top of PAGES', async () => {
    h.perms = new Set(['PAGES', 'PAGES_CREATE']);
    expect((await DELETE(del())).status).toBe(403);
    expect(h.del).not.toHaveBeenCalled();
    h.perms = new Set(['PAGES_DELETE']);
    expect((await DELETE(del())).status).toBe(403);
  });

  it('holders of the sub-permission go through', async () => {
    h.perms = new Set(['PAGES', 'PAGES_CREATE', 'PAGES_DELETE']);
    h.copy.mockResolvedValue({ id: 'p2', name: 'A', slug: 'a', type: 'CUSTOM', status: 'DRAFT', editorType: 'PUCK', createdAt: new Date(), updatedAt: new Date(), publishedAt: null, domains: [] });
    expect((await COPY(post('http://x/api/page/copy', { sourcePageId: 'p1' }))).status).toBe(201);
    expect((await DELETE(del())).status).toBe(200);
    expect(h.del).toHaveBeenCalledWith('p1');
  });
});
