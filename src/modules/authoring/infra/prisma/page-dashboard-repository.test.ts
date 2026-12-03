import { describe, it, expect, vi } from 'vitest';
import { PrismaPageDashboardRepository } from './page-dashboard-repository';
import { PageSlugConflictError } from '../../application/page-dashboard-service';
import { PageLockedError } from '@/lib/pages/page-lock';

interface Row {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  createdAt: Date;
  updatedAt: Date;
  templateName: string | null;
  draftData: unknown;
  publishedData: unknown;
  htmlContent: string | null;
  draftHtml: string | null;
  draftSettings: unknown;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
  publishedAt: Date | null;
  publishState?: string | null;
}

function row(over: Partial<Row> = {}): Row {
  const now = new Date('2026-01-01T00:00:00Z');
  return {
    id: 'p1',
    name: 'Home',
    slug: 'home',
    type: 'CUSTOM',
    status: 'PUBLISHED',
    editorType: 'PUCK',
    createdAt: now,
    updatedAt: now,
    templateName: null,
    draftData: null,
    publishedData: null,
    htmlContent: null,
    draftHtml: null,
    draftSettings: null,
    settings: null,
    meta: null,
    planContent: null,
    publishedAt: now,
    ...over,
  };
}

function makeRepo(initial: Row) {
  const store = new Map<string, Row>([[initial.id, { ...initial }]]);
  const db = {
    page: {
      findFirst: async ({ where }: { where: { id?: string; slug?: string } }) => {
        for (const r of store.values()) {
          if (where.id && r.id === where.id) return r;
          if (where.slug && r.slug === where.slug) return r;
        }
        return null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const current = store.get(where.id)!;
        const next = { ...current, ...data } as Row;
        store.set(where.id, next);
        return next;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const created = { ...row(), id: `p${store.size + 1}`, publishedData: null, publishedAt: null, ...data } as Row;
        store.set(created.id, created);
        return created;
      },
    },
  };
  const repo = new PrismaPageDashboardRepository(db as never, 'default', async () => {}, async () => {});
  return { repo, store };
}

describe('PrismaPageDashboardRepository.update publish promotion', () => {
  it('promotes new draftData to publishedData when content and publish arrive in one call', async () => {
    const { repo } = makeRepo(
      row({ draftData: { root: {}, content: ['old'] }, publishedData: { root: {}, content: ['old'] } }),
    );
    const next = { root: {}, content: ['new'] };

    const updated = await repo.update('p1', { draftData: next, status: 'PUBLISHED' });

    expect(updated.draftData).toEqual(next);
    expect(updated.publishedData).toEqual(next);
  });

  it('keeps the new htmlContent when an HTML page is published in one call', async () => {
    const { repo } = makeRepo(
      row({ editorType: 'HTML', htmlContent: '<p>old</p>', draftHtml: '<p>old</p>' }),
    );

    const updated = await repo.update('p1', { htmlContent: '<p>new</p>', status: 'PUBLISHED' });

    expect(updated.htmlContent).toBe('<p>new</p>');
    expect(updated.draftHtml).toBe('<p>new</p>');
  });

  it('still promotes the stored draft when publishing without content', async () => {
    const { repo } = makeRepo(row({ draftData: { content: ['draft'] }, publishedData: { content: ['live'] } }));

    const updated = await repo.update('p1', { status: 'PUBLISHED' });

    expect(updated.publishedData).toEqual({ content: ['draft'] });
  });

  it('still promotes the stored draftHtml when publishing an HTML page without content', async () => {
    const { repo } = makeRepo(row({ editorType: 'HTML', htmlContent: '<p>live</p>', draftHtml: '<p>draft</p>' }));

    const updated = await repo.update('p1', { status: 'PUBLISHED' });

    expect(updated.htmlContent).toBe('<p>draft</p>');
  });

  it('survives the two-call flow: write htmlContent, then publish', async () => {
    const { repo } = makeRepo(
      row({ editorType: 'HTML', htmlContent: '<p>old</p>', draftHtml: '<p>old</p>' }),
    );

    await repo.update('p1', { htmlContent: '<p>new</p>' });
    const published = await repo.update('p1', { status: 'PUBLISHED' });

    expect(published.htmlContent).toBe('<p>new</p>');
  });

  it('promotes a GRAPESJS page draft on publish', async () => {
    const { repo } = makeRepo(
      row({ editorType: 'GRAPESJS', htmlContent: '<p>live</p>', draftHtml: '<p>draft</p>' }),
    );

    const updated = await repo.update('p1', { status: 'PUBLISHED' });

    expect(updated.htmlContent).toBe('<p>draft</p>');
  });

  it('syncs draftData when only publishedData is written', async () => {
    const { repo } = makeRepo(row({ draftData: { content: ['old'] }, publishedData: { content: ['old'] } }));

    const updated = await repo.update('p1', { publishedData: { content: ['new'] }, status: 'PUBLISHED' });

    expect(updated.publishedData).toEqual({ content: ['new'] });
    expect(updated.draftData).toEqual({ content: ['new'] });
  });

  it('does not touch content columns when only metadata changes', async () => {
    const { repo } = makeRepo(row({ draftData: { content: ['x'] }, publishedData: { content: ['y'] } }));

    const updated = await repo.update('p1', { name: 'Renamed' });

    expect(updated.name).toBe('Renamed');
    expect(updated.draftData).toEqual({ content: ['x'] });
    expect(updated.publishedData).toEqual({ content: ['y'] });
  });
});

describe('PrismaPageDashboardRepository.copyToNew', () => {
  it('copies the unpublished draft and settings as a draft page', async () => {
    const source = row({
      editorType: 'HTML',
      draftData: { content: ['draft'] },
      publishedData: { content: ['live'] },
      htmlContent: '<p>live</p>',
      draftHtml: '<p>draft</p>',
      draftSettings: { headCode: 'draft' },
      settings: { headCode: 'live' },
      meta: { language: 'de', currency: 'EUR' },
      planContent: { plan: 1 },
    });
    const { repo } = makeRepo(source);

    const copy = await repo.copyToNew(await repo.findDetail('p1') as never, 'Home (Copy)', 'home-copy', [], null);

    expect(copy).toMatchObject({
      name: 'Home (Copy)',
      slug: 'home-copy',
      status: 'DRAFT',
      editorType: 'HTML',
      draftData: { content: ['draft'] },
      htmlContent: '<p>draft</p>',
      draftHtml: '<p>draft</p>',
      draftSettings: { headCode: 'draft' },
      settings: { headCode: 'draft' },
      meta: { language: 'de', currency: 'EUR' },
      planContent: { plan: 1 },
    });
    expect(copy.publishedData).toBeNull();
  });
});

function makeTxRepo(initial: Row) {
  const base = makeRepo(initial);
  const store = base.store;
  const pageDomain = {
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    findMany: vi.fn().mockResolvedValue([]),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
  const page = {
    findFirst: async ({ where }: { where: { id: string } }) => store.get(where.id) ?? null,
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const next = { ...store.get(where.id)!, ...data } as Row;
      store.set(where.id, next);
      return next;
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...row(), id: 'p9', ...data })),
  };
  const db: Record<string, unknown> = { page, pageDomain };
  const snapshot = new Map(store);
  db.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    try {
      return await fn(db);
    } catch (err) {
      store.clear();
      for (const [k, v] of snapshot) store.set(k, v);
      throw err;
    }
  });
  const repo = new PrismaPageDashboardRepository(db as never, 't1', async () => {}, async () => {});
  return { repo, store, db, page, pageDomain };
}

describe('PrismaPageDashboardRepository page domains', () => {
  it('syncs PageDomain slugs inside the page update transaction', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    const updated = await repo.update('p1', { slug: 'start' });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(pageDomain.updateMany).toHaveBeenCalledWith({ where: { pageId: 'p1' }, data: { slug: 'start' } });
    expect(updated.slug).toBe('start');
  });

  it('surfaces a P2002 from the slug sync as a slug conflict and keeps the old slug', async () => {
    const { repo, store, pageDomain } = makeTxRepo(row());
    pageDomain.updateMany.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(repo.update('p1', { slug: 'taken' })).rejects.toBeInstanceOf(PageSlugConflictError);
    expect(store.get('p1')!.slug).toBe('home');
  });

  it('does not open a transaction for content-only updates', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    await repo.update('p1', { name: 'Renamed' });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(pageDomain.updateMany).not.toHaveBeenCalled();
  });

  it('replaces the domain set in the same transaction as the page update', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    pageDomain.findMany.mockResolvedValue([{ domainId: 'd1' }]);
    await repo.update('p1', { slug: 'start', domainIds: ['d1', 'd2'] });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(pageDomain.deleteMany).toHaveBeenCalledWith({ where: { pageId: 'p1', domainId: { notIn: ['d1', 'd2'] } } });
    expect(pageDomain.createMany).toHaveBeenCalledWith({
      data: [{ tenantId: 't1', pageId: 'p1', domainId: 'd2', slug: 'start', createdAt: expect.any(Date) }],
    });
  });

  it('creates the page and its domain rows in one transaction', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    const created = await repo.create({ name: 'N', slug: 'n', type: 'custom', domainIds: ['d1'] });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(pageDomain.createMany).toHaveBeenCalledWith({
      data: [{ tenantId: 't1', pageId: created.id, domainId: 'd1', slug: 'n', createdAt: expect.any(Date) }],
    });
  });

  it('stamps rows created together in the order the domain ids were given', async () => {
    const { repo, pageDomain } = makeTxRepo(row());
    await repo.create({ name: 'N', slug: 'n', type: 'custom', domainIds: ['dx', 'da'] });
    const [x, a] = pageDomain.createMany.mock.calls[0][0].data;
    expect([x.domainId, a.domainId]).toEqual(['dx', 'da']);
    expect(a.createdAt.getTime() - x.createdAt.getTime()).toBe(1);
  });

  it('maps a P2002 on create to a slug conflict', async () => {
    const { repo, pageDomain } = makeTxRepo(row());
    pageDomain.createMany.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(repo.create({ name: 'N', slug: 'n', type: 'custom', domainIds: ['d1'] })).rejects.toBeInstanceOf(
      PageSlugConflictError,
    );
  });

  it('copyToNew attaches the given domains', async () => {
    const { repo, pageDomain } = makeTxRepo(row());
    const source = (await repo.findDetail('p1'))!;
    const copy = await repo.copyToNew(source, 'Copy', 'home-copy', ['d1', 'd2'], null);
    expect(pageDomain.createMany).toHaveBeenCalledWith({
      data: [
        { tenantId: 't1', pageId: copy.id, domainId: 'd1', slug: 'home-copy', createdAt: expect.any(Date) },
        { tenantId: 't1', pageId: copy.id, domainId: 'd2', slug: 'home-copy', createdAt: expect.any(Date) },
      ],
    });
  });

  const defaultRows = (pageId: string) => (args: { select?: { isDefault?: boolean } }) =>
    Promise.resolve(
      args.select?.isDefault
        ? [
            { pageId, domainId: 'd1', isDefault: false, createdAt: new Date(1), domain: { isPrimary: true } },
            { pageId, domainId: 'd2', isDefault: false, createdAt: new Date(2), domain: { isPrimary: false } },
          ]
        : [{ domainId: 'd1' }],
    );

  it('create marks the requested default inside the create transaction', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    pageDomain.findMany.mockImplementation(defaultRows('p9'));
    await repo.create({ name: 'N', slug: 'n', type: 'custom', domainIds: ['d1', 'd2'], defaultDomainId: 'd2' });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p9', domainId: 'd2' }] }, data: { isDefault: true } });
  });

  it('update with only a new default writes it in a transaction', async () => {
    const { repo, db, pageDomain } = makeTxRepo(row());
    pageDomain.findMany.mockImplementation(defaultRows('p1'));
    await repo.update('p1', { defaultDomainId: 'd2' });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p1', domainId: 'd2' }] }, data: { isDefault: true } });
  });

  it('update replacing domains without a default picks one by the rule', async () => {
    const { repo, pageDomain } = makeTxRepo(row());
    pageDomain.findMany.mockImplementation(defaultRows('p1'));
    await repo.update('p1', { domainIds: ['d1', 'd2'] });
    expect(pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p1', domainId: 'd1' }] }, data: { isDefault: true } });
  });

  it('copyToNew marks the source default on the copy', async () => {
    const { repo, pageDomain } = makeTxRepo(row());
    pageDomain.findMany.mockImplementation(defaultRows('p9'));
    await repo.copyToNew((await repo.findDetail('p1'))!, 'Copy', 'home-copy', ['d1', 'd2'], 'd2');
    expect(pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p9', domainId: 'd2' }] }, data: { isDefault: true } });
  });

  it('filters the list by domain and by no domain', async () => {
    const { repo, page } = makeTxRepo(row());
    await repo.list({ domainId: 'd1' });
    expect(page.findMany.mock.calls[0][0].where).toEqual({ domains: { some: { domainId: 'd1' } } });
    await repo.list({ domainId: 'none' });
    expect(page.findMany.mock.calls[1][0].where).toEqual({ domains: { none: {} } });
  });

  it('filters the list by funnel steps and by no funnel', async () => {
    const { repo, page, db } = makeTxRepo(row());
    const funnels = [
      { id: 'f1', steps: [{ pageId: 'p1' }, { pageId: 'p2' }, {}] },
      { id: 'f2', steps: [{ pageId: 'p3' }] },
    ];
    db.funnel = {
      findMany: vi.fn(async ({ where }: { where: { id?: string } }) => funnels.filter((f) => !where.id || f.id === where.id)),
    };
    await repo.list({ funnelId: 'f1' });
    expect(page.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['p1', 'p2'] } });
    await repo.list({ funnelId: 'none' });
    expect(page.findMany.mock.calls[1][0].where).toEqual({ id: { notIn: ['p1', 'p2', 'p3'] } });
  });
});

describe('PrismaPageDashboardRepository.create content fields', () => {
  it('writes settings to draftSettings and settings, and planContent', async () => {
    const { repo, store } = makeRepo(row());
    const created = await repo.create({
      name: 'New',
      slug: 'new',
      type: 'checkout',
      settings: { s: 1 },
      planContent: { p: 1 },
    });
    const stored = store.get(created.id)!;
    expect(stored.draftSettings).toEqual({ s: 1 });
    expect(stored.settings).toEqual({ s: 1 });
    expect(stored.planContent).toEqual({ p: 1 });
  });
});

describe('PrismaPageDashboardRepository page lock', () => {
  function lockedRepo() {
    const locked = row({ lockedAt: new Date('2026-12-01T00:00:00Z') } as Partial<Row>);
    const store = new Map<string, Row>([['p1', locked]]);
    const db = {
      page: {
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) => store.get(where.id) ?? null),
        findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.filter((id) => (store.get(id) as { lockedAt?: Date } | undefined)?.lockedAt).map((id) => ({ id })),
        ),
        update: vi.fn(),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...row(), id: 'p2', ...data })),
      },
      $transaction: vi.fn(),
    };
    const repo = new PrismaPageDashboardRepository(db as never, 'default', async () => {}, async () => {});
    return { repo, db, locked };
  }

  it('rejects a content update on a locked page without writing', async () => {
    const { repo, db } = lockedRepo();
    await expect(repo.update('p1', { name: 'x' })).rejects.toBeInstanceOf(PageLockedError);
    expect(db.page.update).not.toHaveBeenCalled();
  });

  it('rejects a domain-only update on a locked page without a transaction', async () => {
    const { repo, db } = lockedRepo();
    await expect(repo.update('p1', { domainIds: ['d1'] })).rejects.toBeInstanceOf(PageLockedError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects copying onto a locked page', async () => {
    const { repo, db, locked } = lockedRepo();
    await expect(repo.copyOnto(locked as never, 'p1')).rejects.toBeInstanceOf(PageLockedError);
    expect(db.page.update).not.toHaveBeenCalled();
  });

  it('copies a locked page to a new unlocked page', async () => {
    const { repo, db, locked } = lockedRepo();
    await repo.copyToNew(locked as never, 'Copy', 'copy', [], null);
    const data = db.page.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.lockedAt).toBeUndefined();
  });

  it('rejects deleting a locked page', async () => {
    const { repo, db } = lockedRepo();
    await expect(repo.delete('p1')).rejects.toBeInstanceOf(PageLockedError);
    expect(db.page.deleteMany).not.toHaveBeenCalled();
  });
});
