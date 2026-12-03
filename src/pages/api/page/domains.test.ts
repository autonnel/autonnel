import { describe, it, expect, vi, beforeEach } from 'vitest';

const svc = vi.hoisted(() => ({
  listDomains: vi.fn(),
  attachToDomain: vi.fn(),
  detachFromDomain: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  list: vi.fn(),
}));

vi.mock('@/composition/make-authoring', () => ({ makeAuthoring: () => ({ pageDashboard: svc }) }));
vi.mock('@/composition/authoring-runtime', () => ({ authoringDepsFromLocals: () => ({}) }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

import { GET as LIST } from './domains/index';
import { POST as ATTACH } from './domains/[domainId]/attach';
import { POST as DETACH } from './domains/[domainId]/detach';
import { POST as CREATE, GET as LIST_PAGES } from './index';
import { PUT } from './[pageId]';
import { PageDashboardError } from '@/modules/authoring/application/page-dashboard-service';

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const call = (route: any, url: string, init: RequestInit, params: Record<string, string> = {}) =>
  route({ request: new Request(url, init), params, locals: {} });

const detailRow = {
  id: 'p1', name: 'P', slug: 'p', type: 'custom', status: 'DRAFT', editorType: 'PUCK',
  templateName: null, draftData: null, publishedData: null, htmlContent: null, draftHtml: null,
  draftSettings: null, settings: null, meta: null, planContent: null, publishedAt: null,
  createdAt: new Date(0), updatedAt: new Date(0),
  domains: [{ id: 'd1', host: 'a.example.com', isPrimary: true, isDefault: true, attachedAt: new Date(0) }],
};

beforeEach(() => vi.clearAllMocks());

describe('GET /api/page/domains', () => {
  it('returns domains with pageCount', async () => {
    svc.listDomains.mockResolvedValue([
      { id: 'd1', host: 'a.example.com', isPrimary: true, pageCount: 2, storage: { secretAccessKey: 'x' }, staticSubdomain: 'cdn' },
    ]);
    const res = await call(LIST, 'http://x/api/page/domains', { method: 'GET' });
    expect(await res.json()).toEqual([{ id: 'd1', host: 'a.example.com', isPrimary: true, pageCount: 2 }]);
  });
});

describe('attach and detach', () => {
  it('attach returns attached and conflicts', async () => {
    const out = { attached: ['p1'], conflicts: [{ pageId: 'p2', slug: 's', pageName: 'N' }] };
    svc.attachToDomain.mockResolvedValue(out);
    const res = await call(ATTACH, 'http://x', json({ pageIds: ['p1', 'p2'] }), { domainId: 'd1' });
    expect(svc.attachToDomain).toHaveBeenCalledWith('d1', ['p1', 'p2']);
    expect(await res.json()).toEqual(out);
  });

  it('detach returns ok', async () => {
    svc.detachFromDomain.mockResolvedValue(undefined);
    const res = await call(DETACH, 'http://x', json({ pageIds: ['p1'] }), { domainId: 'd1' });
    expect(svc.detachFromDomain).toHaveBeenCalledWith('d1', ['p1']);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('rejects more than 200 pageIds and non-arrays with 400', async () => {
    const many = Array.from({ length: 201 }, (_, i) => `p${i}`);
    expect((await call(ATTACH, 'http://x', json({ pageIds: many }), { domainId: 'd1' })).status).toBe(400);
    expect((await call(DETACH, 'http://x', json({ pageIds: 'p1' }), { domainId: 'd1' })).status).toBe(400);
    expect(svc.attachToDomain).not.toHaveBeenCalled();
  });

  it('maps service errors to their status', async () => {
    svc.attachToDomain.mockRejectedValue(new PageDashboardError(404, 'Domain not found'));
    const res = await call(ATTACH, 'http://x', json({ pageIds: ['p1'] }), { domainId: 'zz' });
    expect(res.status).toBe(404);
  });
});

describe('page create, update and list', () => {
  it('POST /api/page forwards domainIds and returns domains without attachedAt', async () => {
    svc.create.mockResolvedValue(detailRow);
    const res = await call(CREATE, 'http://x/api/page', json({ name: 'P', slug: 'p', type: 'custom', domainIds: ['d1'] }));
    expect(svc.create).toHaveBeenCalledWith(expect.objectContaining({ domainIds: ['d1'] }));
    expect((await res.json()).domains).toEqual([{ id: 'd1', host: 'a.example.com', isPrimary: true, isDefault: true }]);
  });

  it('forwards defaultDomainId on create and update', async () => {
    svc.create.mockResolvedValue(detailRow);
    svc.update.mockResolvedValue(detailRow);
    await call(CREATE, 'http://x/api/page', json({ name: 'P', slug: 'p', type: 'custom', domainIds: ['d1'], defaultDomainId: 'd1' }));
    expect(svc.create).toHaveBeenCalledWith(expect.objectContaining({ defaultDomainId: 'd1' }));
    await call(PUT, 'http://x/api/page/p1', { ...json({ defaultDomainId: 'd1' }), method: 'PUT' }, { pageId: 'p1' });
    expect(svc.update).toHaveBeenCalledWith('p1', { defaultDomainId: 'd1' });
    const bad = await call(PUT, 'http://x/api/page/p1', { ...json({ defaultDomainId: 5 }), method: 'PUT' }, { pageId: 'p1' });
    expect(bad.status).toBe(400);
  });

  it('rejects more than 50 domainIds with 400', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `d${i}`);
    const res = await call(CREATE, 'http://x/api/page', json({ name: 'P', slug: 'p', type: 'custom', domainIds: ids }));
    expect(res.status).toBe(400);
    const put = await call(PUT, 'http://x/api/page/p1', { ...json({ domainIds: ids }), method: 'PUT' }, { pageId: 'p1' });
    expect(put.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('rejects empty-string domainIds with 400', async () => {
    const res = await call(CREATE, 'http://x/api/page', json({ name: 'P', slug: 'p', type: 'custom', domainIds: [''] }));
    expect(res.status).toBe(400);
  });

  it('PUT forwards domainIds', async () => {
    svc.update.mockResolvedValue(detailRow);
    await call(PUT, 'http://x/api/page/p1', { ...json({ domainIds: [] }), method: 'PUT' }, { pageId: 'p1' });
    expect(svc.update).toHaveBeenCalledWith('p1', { domainIds: [] });
  });

  it('GET /api/page forwards domainId and returns row domains', async () => {
    svc.list.mockResolvedValue({ items: [detailRow], bindings: [], total: 1, page: 1, perPage: 20, totalPages: 1 });
    const res = await call(LIST_PAGES, 'http://x/api/page?domainId=none', { method: 'GET' });
    expect(svc.list).toHaveBeenCalledWith(expect.objectContaining({ domainId: 'none' }));
    expect((await res.json()).pages[0].domains).toEqual([{ id: 'd1', host: 'a.example.com', isPrimary: true, isDefault: true }]);
  });
});
