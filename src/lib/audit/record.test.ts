import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  const rows: any[] = [];
  let seq = 0;
  const state = {
    rows,
    failWrites: false,
    funnels: [] as Array<{ id: string; steps: unknown; urlPath?: string; urlDomain?: { id: string; host: string } }>,
    urls: new Map<string, string>(),
    visits: [] as Array<{ pageId: string; visits: number; adVisits: number }>,
    reset() {
      rows.length = 0;
      seq = 0;
      state.failWrites = false;
      state.funnels = [];
      state.urls = new Map();
      state.visits = [];
    },
  };
  const auditLog = {
    create: vi.fn(async ({ data }: any) => {
      if (state.failWrites) throw new Error('db down');
      const row = { id: `al${rows.length + 1}`, seq: BigInt(++seq), ...data };
      rows.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }: any) => {
      if (state.failWrites) throw new Error('db down');
      const hits = rows
        .filter((r) => r.tenantId === where.tenantId && r.coalesceKey === where.coalesceKey && r.occurredAt >= where.occurredAt.gte)
        .sort((a, b) => b.occurredAt - a.occurredAt);
      return hits[0] ?? null;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.find((r) => r.id === where.id);
      Object.assign(row, data);
      return row;
    }),
  };
  const queryRawUnsafe = vi.fn(async (_sql: string, ..._params: unknown[]) => state.visits);
  const funnelFindMany = vi.fn(async () => state.funnels);
  return { state, auditLog, queryRawUnsafe, funnelFindMany, errorLog: vi.fn() };
});

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({ auditLog: h.auditLog, funnel: { findMany: h.funnelFindMany }, page: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({ id, type: 'CUSTOM' })) }, $queryRawUnsafe: h.queryRawUnsafe }),
  getRequestDb: () => undefined,
  runWithRequestDb: (fn: () => unknown) => fn(),
  disposeRequestDb: async () => {},
}));
vi.mock('@/lib/storefront/sibling-hosts', () => ({
  loadPageEntryUrls: vi.fn(async (ids: string[]) => new Map(ids.filter((id) => h.state.urls.has(id)).map((id) => [id, h.state.urls.get(id)!]))),
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: h.errorLog, child: vi.fn() }),
}));

import { recordAudit, diffFields, flushAuditForTests, snapshotAuditPages, auditContentHash, REDACTED, setAuditWrittenHook } from './record';
import { beginRequestAudit, runWithContext, runWithTenant, semanticAuditWritten } from '@/lib/tenant/context';
import type { AuditActor } from './types';

const T0 = new Date('2026-12-02T10:00:00Z');
const MIN = 60_000;

function inRequest<T>(actor: AuditActor, fn: () => T, defer?: (p: Promise<unknown>) => void): T {
  return runWithContext({ tenantId: 't1', principal: null }, () => {
    beginRequestAudit({ actor, defer });
    return fn();
  });
}

const session: AuditActor = { kind: 'session', userId: 'u1', ip: '1.2.3.4', userAgent: 'UA', requestPath: '/api/pages/p1' };

beforeEach(() => {
  h.state.reset();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('diffFields', () => {
  it('lists only changed fields with scalar values', () => {
    expect(diffFields({ name: 'A', slug: 's', n: 1, on: true }, { name: 'B', slug: 's', n: 2, on: true })).toEqual([
      { field: 'name', before: 'A', after: 'B' },
      { field: 'n', before: 1, after: 2 },
    ]);
  });

  it('treats a missing side as null', () => {
    expect(diffFields({}, { tag: 'x' })).toEqual([{ field: 'tag', before: null, after: 'x' }]);
  });

  it('redacts secret-looking fields, credentials, TOTP data and the given secret fields', () => {
    const changes = diffFields(
      { apiKey: 'sk-old', secretKey: 'sk_live_old', apiToken: 't1', clientSecret: 'a', password: 'p', credentials: { k: 1 }, totpSeed: 'x', webhookUrl: 'u1', mode: 'live', publishableKey: 'pk_1' },
      { apiKey: 'sk-new', secretKey: 'sk_live_new', apiToken: 't2', clientSecret: 'b', password: 'q', credentials: { k: 2 }, totpSeed: 'y', webhookUrl: 'u2', mode: 'test', publishableKey: 'pk_2' },
      { secretFields: ['webhookUrl'] },
    );
    const byField = Object.fromEntries(changes.map((c) => [c.field, c]));
    for (const f of ['apiKey', 'secretKey', 'apiToken', 'clientSecret', 'password', 'credentials', 'totpSeed', 'webhookUrl']) {
      expect(byField[f]).toEqual({ field: f, before: REDACTED, after: REDACTED });
    }
    expect(byField.mode).toEqual({ field: 'mode', before: 'live', after: 'test' });
    expect(byField.publishableKey).toEqual({ field: 'publishableKey', before: 'pk_1', after: 'pk_2' });
    expect(JSON.stringify(changes)).not.toMatch(/sk-old|sk-new|sk_live/);
  });

  it('redacts secrets nested in object values and truncates long values to 200 characters', () => {
    const [nested] = diffFields({ provider: { name: 'x', token: 'tok-1' } }, { provider: { name: 'y', token: 'tok-2' } });
    expect(String(nested.after)).toContain(REDACTED);
    expect(String(nested.after)).not.toContain('tok-2');
    const [long] = diffFields({ title: 'a' }, { title: 'x'.repeat(500) });
    expect((long.after as string).length).toBe(200);
  });
});

describe('auditContentHash', () => {
  it('is the first 16 hex characters of the sha256 of the document', () => {
    expect(auditContentHash({ a: 1 })).toMatch(/^[0-9a-f]{16}$/);
    expect(auditContentHash({ a: 1 })).toBe(auditContentHash({ a: 1 }));
    expect(auditContentHash({ a: 1 })).not.toBe(auditContentHash({ a: 2 }));
  });
});

describe('recordAudit', () => {
  it('writes one row with the tenant and actor from the request context and marks the request', async () => {
    let marked = false;
    inRequest(session, () => {
      recordAudit({ action: 'config.changed', entityType: 'config', entityId: 'llm', summary: 'LLM settings changed', changes: [{ field: 'apiKey', before: 'a', after: 'b' }] });
      marked = semanticAuditWritten();
    });
    await flushAuditForTests();
    expect(marked).toBe(true);
    expect(h.state.rows).toHaveLength(1);
    expect(h.state.rows[0]).toMatchObject({
      tenantId: 't1',
      occurredAt: T0,
      actorKind: 'session',
      actorUserId: 'u1',
      ip: '1.2.3.4',
      userAgent: 'UA',
      requestPath: '/api/pages/p1',
      action: 'config.changed',
      entityType: 'config',
      entityId: 'llm',
      summary: 'LLM settings changed',
      changes: [{ field: 'apiKey', before: REDACTED, after: REDACTED }],
      context: { scoped: false, funnelIds: [], pages: [] },
      coalesceKey: null,
    });
  });

  it('records the API key and channel of external callers', async () => {
    inRequest({ kind: 'mcp', userId: 'u1', apiKeyId: 'k1' }, () =>
      recordAudit({ action: 'funnel.updated', entityType: 'funnel', entityId: 'f1', summary: 'Funnel renamed' }),
    );
    await flushAuditForTests();
    expect(h.state.rows[0]).toMatchObject({ actorKind: 'mcp', apiKeyId: 'k1', actorUserId: 'u1' });
    expect(h.state.rows[0].context).toEqual({ scoped: true, funnelIds: ['f1'], pages: [] });
  });

  it('hands the write to the request defer hook (waitUntil on Workers)', async () => {
    const defer = vi.fn();
    inRequest(session, () => recordAudit({ action: 'role.updated', entityType: 'role', summary: 'x' }), defer);
    expect(defer).toHaveBeenCalledTimes(1);
    expect(defer.mock.calls[0]![0]).toBeInstanceOf(Promise);
    await flushAuditForTests();
  });

  it('uses the system actor and default tenant outside a request', async () => {
    recordAudit({ action: 'role.updated', entityType: 'role', summary: 'x' });
    await flushAuditForTests();
    expect(h.state.rows[0]).toMatchObject({ actorKind: 'system', actorUserId: null });
  });

  it('never throws or rejects when the write fails, and logs the failure', async () => {
    h.state.failWrites = true;
    let returned = false;
    inRequest(session, () => {
      recordAudit({ action: 'page.deleted', entityType: 'page', entityId: 'p1', summary: 'Deleted' });
      returned = true;
    });
    expect(returned).toBe(true);
    await expect(flushAuditForTests()).resolves.toBeUndefined();
    expect(h.state.rows).toHaveLength(0);
    expect(h.errorLog).toHaveBeenCalledWith('audit write failed', expect.objectContaining({ action: 'page.deleted' }));
  });

  it('never throws when building the entry fails', () => {
    const changes = [{ field: 'x', get before(): never { throw new Error('boom'); }, after: 1 }] as any;
    expect(() => recordAudit({ action: 'page.updated', entityType: 'x', summary: 's', changes })).not.toThrow();
  });
});

describe('audit written hook', () => {
  afterEach(() => setAuditWrittenHook(undefined));

  it('is called once the row is inserted, with the tenant and entry, in the scope of the write', async () => {
    const calls: unknown[] = [];
    setAuditWrittenHook((tenantId, entry) => calls.push({ tenantId, entry, rows: h.state.rows.length }));
    inRequest(session, () => recordAudit({ action: 'page.deleted', entityType: 'page', entityId: 'p1', summary: 'Deleted' }));
    expect(calls).toEqual([]);
    await flushAuditForTests();
    expect(calls).toEqual([{ tenantId: 't1', entry: { action: 'page.deleted', entityType: 'page', entityId: 'p1' }, rows: 1 }]);
  });

  it('is not called when the insert fails or when a save coalesces into an existing row', async () => {
    const hook = vi.fn();
    setAuditWrittenHook(hook);
    const save = () => recordAudit({ action: 'page.content_saved', entityType: 'page', entityId: 'p1', summary: 's', coalesce: true });
    inRequest(session, save);
    await flushAuditForTests();
    inRequest(session, save);
    await flushAuditForTests();
    expect(hook).toHaveBeenCalledTimes(1);
    h.state.failWrites = true;
    inRequest(session, () => recordAudit({ action: 'page.deleted', entityType: 'page', entityId: 'p1', summary: 'Deleted' }));
    await flushAuditForTests();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('keeps the entry when the hook throws', async () => {
    setAuditWrittenHook(() => {
      throw new Error('boom');
    });
    inRequest(session, () => recordAudit({ action: 'page.deleted', entityType: 'page', entityId: 'p1', summary: 'Deleted' }));
    await flushAuditForTests();
    expect(h.state.rows).toHaveLength(1);
    expect(h.errorLog).not.toHaveBeenCalled();
  });
});

describe('coalescing', () => {
  const save = (actor: AuditActor, before: string, after: string, pageId = 'p1') =>
    inRequest(actor, () =>
      recordAudit({
        action: 'page.content_saved',
        entityType: 'page',
        entityId: pageId,
        summary: 'Content saved',
        changes: [{ field: 'content', before, after }],
        coalesce: true,
      }),
    );

  it('folds 20 saves by one editor within 5 minutes into one row', async () => {
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(new Date(T0.getTime() + i * 15_000));
      save(session, `h${i}`, `h${i + 1}`);
      await flushAuditForTests();
    }
    expect(h.state.rows).toHaveLength(1);
    const row = h.state.rows[0];
    expect(row.seq).toBe(1n);
    expect(row.changes).toEqual([{ field: 'content', before: 'h0', after: 'h20' }]);
    expect(row.occurredAt).toEqual(new Date(T0.getTime() + 19 * 15_000));
  });

  it('serialises saves fired together so they still fold into one row', async () => {
    save(session, 'h0', 'h1');
    save(session, 'h1', 'h2');
    save(session, 'h2', 'h3');
    await flushAuditForTests();
    expect(h.state.rows).toHaveLength(1);
    expect(h.state.rows[0].changes).toEqual([{ field: 'content', before: 'h0', after: 'h3' }]);
  });

  it('starts a new row for another actor, another page, or after 10 quiet minutes', async () => {
    save(session, 'a', 'b');
    await flushAuditForTests();
    save({ kind: 'mcp', userId: 'u1', apiKeyId: 'k1' }, 'b', 'c');
    await flushAuditForTests();
    save(session, 'x', 'y', 'p2');
    await flushAuditForTests();
    vi.setSystemTime(new Date(T0.getTime() + 11 * MIN));
    save(session, 'b', 'c');
    await flushAuditForTests();
    expect(h.state.rows).toHaveLength(4);
  });

  it('does not coalesce entries without the flag', async () => {
    for (let i = 0; i < 3; i++) {
      inRequest(session, () => recordAudit({ action: 'page.published', entityType: 'page', entityId: 'p1', summary: 'Published' }));
    }
    await flushAuditForTests();
    expect(h.state.rows).toHaveLength(3);
    expect(h.state.rows.every((r) => r.coalesceKey === null)).toBe(true);
  });
});

describe('context.pages', () => {
  it('uses the funnel URL for a page that has no address of its own', async () => {
    h.state.urls.set('p2', 'https://shop.example/two');
    h.state.funnels = [
      { id: 'fA', steps: [{ pageId: 'p1' }], urlPath: 'sale', urlDomain: { id: 'd', host: 'shop.example' } },
      { id: 'fB', steps: [{ pageId: 'p2' }], urlPath: 'b', urlDomain: { id: 'd', host: 'shop.example' } },
    ];
    expect((await runWithTenant('t1', () => snapshotAuditPages(['p1', 'p2']))).map((r) => r.url)).toEqual(['https://shop.example/sale', 'https://shop.example/two']);
  });

  it('expands page ids into url, funnel and 3-day visits', async () => {
    h.state.urls.set('p1', 'https://shop.example/landing');
    h.state.funnels = [{ id: 'fA', steps: [{ pageId: 'p1' }, { pageId: 'p9' }] }];
    h.state.visits = [{ pageId: 'p1', visits: 42, adVisits: 30 }];
    inRequest(session, () =>
      recordAudit({ action: 'page.published', entityType: 'page', entityId: 'p1', summary: 'Published', context: { pageIds: ['p1', 'p2'] } }),
    );
    await flushAuditForTests();
    expect(h.state.rows[0].context).toEqual({
      scoped: true,
      funnelIds: ['fA'],
      pages: [
        { pageId: 'p1', url: 'https://shop.example/landing', funnelId: 'fA', visits3d: 42, adVisits3d: 30 },
        { pageId: 'p2', url: null, funnelId: null, visits3d: 0, adVisits3d: 0 },
      ],
    });
    const [sql, tenantId, since, ids] = h.queryRawUnsafe.mock.calls[0]!;
    expect(sql).toMatch(/page_engagement/);
    expect(sql).toMatch(/GROUP BY/);
    expect(tenantId).toBe('t1');
    expect(ids).toEqual(['p1', 'p2']);
    expect(since).toEqual(new Date(T0.getTime() - 3 * 24 * 60 * MIN));
  });

  it('keeps the state captured before the change for pages that are gone afterwards', async () => {
    h.state.urls.set('p1', 'https://shop.example/old');
    h.state.funnels = [{ id: 'fB', steps: [{ pageId: 'p1' }] }];
    const refs = await runWithTenant('t1', () => snapshotAuditPages(['p1']));
    expect(refs).toEqual([{ pageId: 'p1', url: 'https://shop.example/old', funnelIds: ['fB'] }]);

    h.state.urls.clear();
    h.state.funnels = [];
    h.state.visits = [{ pageId: 'p1', visits: 5, adVisits: 1 }];
    inRequest({ kind: 'mcp', userId: 'u1', apiKeyId: 'k1' }, () =>
      recordAudit({ action: 'page.deleted', entityType: 'page', entityId: 'p1', summary: 'Deleted', context: { pageRefs: refs } }),
    );
    await flushAuditForTests();
    expect(h.state.rows[0].context).toEqual({
      scoped: true,
      funnelIds: ['fB'],
      pages: [{ pageId: 'p1', url: 'https://shop.example/old', funnelId: 'fB', visits3d: 5, adVisits3d: 1 }],
    });
  });

  it('caps the snapshot at 100 pages', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `p${i}`);
    inRequest(session, () => recordAudit({ action: 'domain.removed', entityType: 'domain', entityId: 'd1', summary: 'x', context: { pageIds: ids } }));
    await flushAuditForTests();
    expect(h.state.rows[0].context.pages).toHaveLength(100);
    expect(h.queryRawUnsafe.mock.calls[0]![3]).toHaveLength(100);
  });

  it('treats a domain with no pages as tenant-wide and a page entity as scoped even without pages', async () => {
    inRequest(session, () => {
      recordAudit({ action: 'domain.added', entityType: 'domain', entityId: 'd1', summary: 'x', context: { pageIds: [] } });
      recordAudit({ action: 'page.created', entityType: 'page', entityId: 'p7', summary: 'x' });
    });
    await flushAuditForTests();
    const byAction = Object.fromEntries(h.state.rows.map((r) => [r.action, r.context]));
    expect(byAction['domain.added']).toEqual({ scoped: false, funnelIds: [], pages: [] });
    expect(byAction['page.created'].scoped).toBe(true);
    expect(h.queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('scopes an entry to the funnels passed in context.funnelIds', async () => {
    inRequest(session, () => recordAudit({ action: 'experiment.started', entityType: 'experiment', entityId: 'e1', summary: 'x', context: { funnelIds: ['f9'] } }));
    await flushAuditForTests();
    expect(h.state.rows[0].context).toEqual({ scoped: true, funnelIds: ['f9'], pages: [] });
  });

  it('still writes the entry when the visit lookup fails', async () => {
    h.queryRawUnsafe.mockRejectedValueOnce(new Error('slow'));
    inRequest(session, () => recordAudit({ action: 'page.published', entityType: 'page', entityId: 'p1', summary: 'x', context: { pageIds: ['p1'] } }));
    await flushAuditForTests();
    expect(h.state.rows[0].context.pages).toEqual([{ pageId: 'p1', url: null, funnelId: null, visits3d: 0, adVisits3d: 0 }]);
  });
});
