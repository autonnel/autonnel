import { describe, it, expect, vi, beforeEach } from 'vitest';

const { PageDashboardError } = vi.hoisted(() => ({
  PageDashboardError: class PageDashboardError extends Error {
    constructor(readonly status: number, message: string) {
      super(message);
    }
  },
}));

const saveFromPage = vi.fn();
const list = vi.fn();
const remove = vi.fn();
const get = vi.fn();
const create = vi.fn();
let principal: unknown = null;

vi.mock('@/composition/make-authoring', () => ({
  makeAuthoring: () => ({
    pageTemplates: { saveFromPage, list, delete: remove, get },
    pageDashboard: { create },
  }),
}));
vi.mock('@/composition/authoring-runtime', () => ({ authoringDepsFromLocals: () => ({}) }));
vi.mock('@/modules/identity/application/principal-resolution', () => {
  class ForbiddenError extends Error {}
  return {
    requireFeature: (key: string) => {
      const perms = (principal as { permissions?: Set<string> } | null)?.permissions;
      if (!perms?.has(key)) throw new ForbiddenError(key);
    },
    getPrincipal: () => principal,
    ForbiddenError,
  };
});
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k.toLowerCase().replace('_', '.') }));
vi.mock('@/modules/authoring/application/page-dashboard-service', () => ({ PageDashboardError }));

import { POST as SAVE } from '../page/[pageId]/save-as-template';
import { GET as LIST } from './index';
import { DELETE } from './[templateId]';
import { POST as CREATE_PAGE } from '../page/index';

const summary = {
  id: 't1',
  name: 'X',
  pageType: 'CHECKOUT',
  defaultSlug: 'checkout',
  createdAt: new Date('2026-11-27T00:00:00Z'),
  createdBy: 'Alice',
};

function json(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  principal = { kind: 'user', userId: 'u1', permissions: new Set(['pages', 'pages.create', 'pages.delete']) };
});

describe('POST /api/page/:pageId/save-as-template', () => {
  it('saves with the user id and returns 201 with the custom key', async () => {
    saveFromPage.mockResolvedValue(summary);
    const res = await SAVE({ request: json('http://x/api/page/p1/save-as-template', 'POST', { name: 'X' }), params: { pageId: 'p1' }, locals: {} } as never);
    expect(res.status).toBe(201);
    expect(saveFromPage).toHaveBeenCalledWith('p1', 'X', 'u1');
    expect(await res.json()).toEqual({ ...summary, key: 'custom:t1', createdAt: '2026-11-27T00:00:00.000Z' });
  });

  it('passes a null creator for api keys and maps service errors', async () => {
    principal = { kind: 'apiClient', apiKeyId: 'k', permissions: new Set(['pages']) };
    saveFromPage.mockRejectedValue(new PageDashboardError(400, 'Only component (Puck) pages can be saved as templates'));
    const res = await SAVE({ request: json('http://x', 'POST', {}), params: { pageId: 'h1' }, locals: {} } as never);
    expect(saveFromPage).toHaveBeenCalledWith('h1', undefined, null);
    expect(res.status).toBe(400);
  });
});

describe('GET /api/page-templates', () => {
  it('reports canDelete false without pages.delete', async () => {
    principal = { kind: 'user', userId: 'u1', permissions: new Set(['pages']) };
    list.mockResolvedValue([summary]);
    const res = await LIST({ request: new Request('http://x/api/page-templates'), params: {}, locals: {} } as never);
    const body = (await res.json()) as { canDelete: boolean; templates: Array<{ key: string }> };
    expect(body.canDelete).toBe(false);
    expect(body.templates[0].key).toBe('custom:t1');
  });

  it('reports canDelete true with pages.delete', async () => {
    principal = { kind: 'user', userId: 'u1', permissions: new Set(['pages', 'pages.delete']) };
    list.mockResolvedValue([]);
    const res = await LIST({ request: new Request('http://x/api/page-templates'), params: {}, locals: {} } as never);
    expect(((await res.json()) as { canDelete: boolean }).canDelete).toBe(true);
  });
});

describe('DELETE /api/page-templates/:templateId', () => {
  it('deletes the template', async () => {
    remove.mockResolvedValue(undefined);
    const res = await DELETE({ request: new Request('http://x', { method: 'DELETE' }), params: { templateId: 't1' }, locals: {} } as never);
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith('t1');
  });

  it('requires pages as well as pages.delete', async () => {
    principal = { kind: 'user', userId: 'u1', permissions: new Set(['pages.delete']) };
    const res = await DELETE({ request: new Request('http://x', { method: 'DELETE' }), params: { templateId: 't1' }, locals: {} } as never);
    expect(res.status).toBe(403);
    expect(remove).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown template', async () => {
    remove.mockRejectedValue(new PageDashboardError(404, 'Template not found'));
    const res = await DELETE({ request: new Request('http://x', { method: 'DELETE' }), params: { templateId: 'nope' }, locals: {} } as never);
    expect(res.status).toBe(404);
  });
});

describe('POST /api/page with templateId', () => {
  const input = { name: 'New', slug: 'new', type: 'checkout', editorType: 'PUCK' };

  it('seeds the page from the saved template', async () => {
    get.mockResolvedValue({ ...summary, body: { draftData: { d: 1 }, settings: { s: 1 }, meta: { m: 1 }, planContent: { p: 1 } } });
    create.mockResolvedValue({ id: 'n1', name: 'New', slug: 'new', type: 'CHECKOUT', status: 'DRAFT', editorType: 'PUCK', createdAt: new Date(), updatedAt: new Date(), publishedAt: null, domains: [] });
    const res = await CREATE_PAGE({ request: json('http://x/api/page', 'POST', { ...input, templateId: 't1' }), params: {}, locals: {} } as never);
    expect(res.status).toBe(201);
    expect(get).toHaveBeenCalledWith('t1');
    const arg = create.mock.calls[0][0];
    expect(arg).toMatchObject({ draftData: { d: 1 }, settings: { s: 1 }, meta: { m: 1 }, planContent: { p: 1 } });
    expect(arg.templateName).toBeUndefined();
    expect(arg.templateId).toBeUndefined();
  });

  it('rejects templateId for html pages', async () => {
    const res = await CREATE_PAGE({ request: json('http://x/api/page', 'POST', { ...input, editorType: 'HTML', templateId: 't1' }), params: {}, locals: {} } as never);
    expect(res.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects templateName together with templateId', async () => {
    const res = await CREATE_PAGE({ request: json('http://x/api/page', 'POST', { ...input, templateName: 'CHECKOUT', templateId: 't1' }), params: {}, locals: {} } as never);
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown template and creates nothing', async () => {
    get.mockRejectedValue(new PageDashboardError(404, 'Template not found'));
    const res = await CREATE_PAGE({ request: json('http://x/api/page', 'POST', { ...input, templateId: 'gone' }), params: {}, locals: {} } as never);
    expect(res.status).toBe(404);
    expect(create).not.toHaveBeenCalled();
  });
});
