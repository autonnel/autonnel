import { describe, it, expect, beforeEach, vi } from 'vitest';

const audit = vi.hoisted(() => ({ entries: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/audit/record', () => ({ recordAudit: (entry: Record<string, unknown>) => audit.entries.push(entry) }));
import { PAGE_NAME_MAX } from '@/contracts/pages';
import {
  PageTemplateService,
  parseTemplateKey,
  toTemplateKey,
  type NewPageTemplate,
  type PageTemplate,
  type PageTemplateRepositoryPort,
  type PageTemplateSummary,
} from './page-template-service';
import { detail } from './page-dashboard-service.fixtures';
import type { PageDetailBase } from './page-dashboard-service';

class FakeTemplates implements PageTemplateRepositoryPort {
  rows = new Map<string, PageTemplate>();
  fakeCount: number | null = null;
  last: NewPageTemplate | null = null;
  async count() {
    return this.fakeCount ?? this.rows.size;
  }
  async create(t: NewPageTemplate): Promise<PageTemplateSummary> {
    this.last = t;
    const row: PageTemplate = {
      id: `t${this.rows.size + 1}`,
      name: t.name,
      pageType: t.pageType,
      defaultSlug: t.defaultSlug,
      createdAt: new Date(),
      createdBy: null,
      body: t.body,
    };
    this.rows.set(row.id, row);
    const { body: _body, ...summary } = row;
    return summary;
  }
  async list() {
    return [...this.rows.values()].map(({ body: _body, ...s }) => s);
  }
  async find(id: string) {
    return this.rows.get(id) ?? null;
  }
  async delete(id: string) {
    return this.rows.delete(id);
  }
}

describe('PageTemplateService', () => {
  let templates: FakeTemplates;
  let pages: Map<string, PageDetailBase>;
  let svc: PageTemplateService;

  beforeEach(() => {
    templates = new FakeTemplates();
    pages = new Map();
    svc = new PageTemplateService({ templates, pages: { findDetail: async (id) => pages.get(id) ?? null } });
    pages.set(
      'p1',
      detail({
        id: 'p1',
        name: 'V1104',
        slug: 'rovelia-checkout',
        type: 'CHECKOUT',
        editorType: 'PUCK',
        draftData: { d: 1 },
        draftSettings: { s: 1 },
        meta: { m: 1 },
        planContent: null,
      }),
    );
  });

  it('saves the snapshot of a puck page', async () => {
    const saved = await svc.saveFromPage('p1', '  ', 'u1');
    expect(saved.name).toBe('V1104');
    expect(templates.last).toEqual({
      name: 'V1104',
      pageType: 'CHECKOUT',
      defaultSlug: 'rovelia-checkout',
      sourcePageId: 'p1',
      createdById: 'u1',
      body: { draftData: { d: 1 }, settings: { s: 1 }, meta: { m: 1 }, planContent: null },
    });
  });

  it('uses the given name trimmed', async () => {
    await svc.saveFromPage('p1', ' My tpl ', null);
    expect(templates.last?.name).toBe('My tpl');
  });

  it('rejects html pages', async () => {
    pages.set('h1', detail({ id: 'h1', editorType: 'HTML' }));
    await expect(svc.saveFromPage('h1', 'x', null)).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a missing page', async () => {
    await expect(svc.saveFromPage('nope', 'x', null)).rejects.toMatchObject({ status: 404, message: 'Page not found' });
  });

  it('rejects a name over PAGE_NAME_MAX', async () => {
    await expect(svc.saveFromPage('p1', 'x'.repeat(PAGE_NAME_MAX + 1), null)).rejects.toMatchObject({ status: 400 });
  });

  it('rejects the 201st template', async () => {
    templates.fakeCount = 200;
    await expect(svc.saveFromPage('p1', 'x', null)).rejects.toMatchObject({ status: 409 });
  });

  it('rejects a body over 2 MB', async () => {
    pages.set('big', detail({ id: 'big', editorType: 'PUCK', draftData: { s: 'x'.repeat(2 * 1024 * 1024) } }));
    await expect(svc.saveFromPage('big', 'x', null)).rejects.toMatchObject({ status: 413 });
  });

  it('get and delete return 404 for unknown ids', async () => {
    await expect(svc.get('nope')).rejects.toMatchObject({ status: 404, message: 'Template not found' });
    await expect(svc.delete('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('get returns the body of a saved template', async () => {
    const saved = await svc.saveFromPage('p1', 'x', null);
    expect((await svc.get(saved.id)).body.draftData).toEqual({ d: 1 });
  });

  it('parses and builds template keys', () => {
    expect(toTemplateKey('abc')).toBe('custom:abc');
    expect(parseTemplateKey('custom:abc')).toBe('abc');
    expect(parseTemplateKey('CHECKOUT')).toBeNull();
    expect(parseTemplateKey('custom:')).toBeNull();
  });
  it('records template.created and template.deleted, nothing for a failed save', async () => {
    audit.entries.length = 0;
    await svc.saveFromPage('missing', undefined, null).catch(() => undefined);
    expect(audit.entries).toEqual([]);
    const saved = await svc.saveFromPage('p1', 'Hero', 'u1');
    await svc.delete(saved.id);
    expect(audit.entries).toEqual([
      expect.objectContaining({ action: 'template.created', entityType: 'template', entityId: saved.id, entityLabel: 'Hero', changes: [{ field: 'sourcePageId', before: null, after: 'p1' }] }),
      expect.objectContaining({ action: 'template.deleted', entityType: 'template', entityId: saved.id }),
    ]);
  });
});
