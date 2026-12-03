import { describe, it, expect, vi, beforeEach } from 'vitest';

// Review Focus 2: a page change made through MCP by an API key, from the tool handler through the
// real service and recordAudit down to the stored row (only the database is faked).
const h = vi.hoisted(() => ({
  rows: [] as any[],
  urls: (_ids: string[]) => new Map<string, string>(),
  service: null as unknown,
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    auditLog: {
      create: async ({ data }: any) => {
        h.rows.push({ id: `al${h.rows.length + 1}`, ...data });
      },
      findFirst: async () => null,
      update: async () => undefined,
    },
    funnel: { findMany: async () => [{ id: 'f1', steps: [{ stepSlug: 'lp', pageId: 'p1' }] }] },
    $queryRawUnsafe: async (_sql: string, _tenant: string, _since: Date, ids: string[]) => ids.map((pageId) => ({ pageId, visits: 42, adVisits: 17 })),
  }),
  getRequestDb: () => undefined,
  runWithRequestDb: (fn: () => unknown) => fn(),
  disposeRequestDb: async () => {},
}));
vi.mock('@/lib/storefront/sibling-hosts', () => ({
  loadPageEntryUrls: async (ids: string[]) => h.urls(ids),
}));
vi.mock('@/composition/make-authoring', () => ({ makeAuthoring: () => ({ pageDashboard: h.service }) }));
vi.mock('@/composition/authoring-runtime', () => ({ authoringDepsFromLocals: () => ({}) }));
vi.mock('@/modules/identity/published/principal', () => ({ requireFeature: () => undefined }));

import { pageTools } from './pages';
import { PageDashboardService } from '@/modules/authoring/application/page-dashboard-service';
import { detail, FakeDomains, FakeRepo } from '@/modules/authoring/application/page-dashboard-service.fixtures';
import { flushAuditForTests } from '@/lib/audit/record';
import { beginRequestAudit, runWithContext, semanticAuditWritten } from '@/lib/tenant/context';

const mcpActor = { kind: 'mcp' as const, userId: 'u1', apiKeyId: 'key-1', requestPath: '/api/mcp' };

function inMcpRequest<T>(fn: () => Promise<T>): Promise<{ result: T; semantic: boolean }> {
  return runWithContext({ tenantId: 't1', principal: null }, async () => {
    beginRequestAudit({ actor: mcpActor });
    const result = await fn();
    return { result, semantic: semanticAuditWritten() };
  });
}

let repo: FakeRepo;
let domains: FakeDomains;

beforeEach(() => {
  h.rows.length = 0;
  repo = new FakeRepo();
  domains = new FakeDomains(() => new Map([...repo.rows.values()].map((r) => [r.id, r.name])));
  repo.domains = domains;
  repo.rows.set('p1', detail({ id: 'p1', name: 'Landing', slug: 'lp', draftData: { v: 1 } }));
  domains.write('p1', 'lp', ['d1']);
  const del = repo.delete.bind(repo);
  repo.delete = async (id: string) => {
    domains.links = domains.links.filter((l) => l.pageId !== id);
    return del(id);
  };
  h.urls = (ids) =>
    new Map(domains.links.filter((l) => ids.includes(l.pageId)).map((l) => [l.pageId, `https://${domains.ref(l).host}/${l.slug}`]));
  h.service = new PageDashboardService({ pages: repo, pageDomains: domains });
});

describe('MCP page changes by an API key', () => {
  it('a deleted page: one page.deleted row with the mcp actor, key id, former URL and visits', async () => {
    const { semantic } = await inMcpRequest(() => (h.service as PageDashboardService).delete('p1'));
    await flushAuditForTests();
    expect(repo.rows.has('p1')).toBe(false);
    expect(semantic).toBe(true);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({
      tenantId: 't1',
      action: 'page.deleted',
      entityType: 'page',
      entityId: 'p1',
      entityLabel: 'Landing',
      actorKind: 'mcp',
      apiKeyId: 'key-1',
      actorUserId: 'u1',
      requestPath: '/api/mcp',
      context: {
        scoped: true,
        funnelIds: ['f1'],
        pages: [{ pageId: 'p1', url: 'https://a.com/lp', funnelId: 'f1', visits3d: 42, adVisits3d: 17 }],
      },
    });
  });

  it('update_page writing htmlContent on an HTML page: one non-coalesced page.published row', async () => {
    repo.rows.set('p1', detail({ id: 'p1', name: 'Landing', slug: 'lp', editorType: 'HTML', status: 'PUBLISHED', htmlContent: '<p>a</p>', draftHtml: '<p>a</p>' }));
    const tool = pageTools().find((t) => t.name === 'update_page')!;
    await inMcpRequest(() => tool.handler({ pageId: 'p1', htmlContent: '<p>b</p>' }, { locals: {} } as never));
    await flushAuditForTests();
    expect(h.rows.map((r) => r.action)).toEqual(['page.published']);
    expect(h.rows[0]).toMatchObject({ actorKind: 'mcp', apiKeyId: 'key-1', coalesceKey: null });
  });

  it('update_page with publish through the MCP handler: one page.published row, no other entry', async () => {
    const tool = pageTools().find((t) => t.name === 'update_page')!;
    const { semantic } = await inMcpRequest(() => tool.handler({ pageId: 'p1', publish: true }, { locals: {} } as never));
    await flushAuditForTests();
    expect(semantic).toBe(true);
    expect(h.rows.map((r) => r.action)).toEqual(['page.published']);
    expect(h.rows[0]).toMatchObject({
      actorKind: 'mcp',
      apiKeyId: 'key-1',
      entityId: 'p1',
      context: { pages: [{ pageId: 'p1', url: 'https://a.com/lp', funnelId: 'f1', visits3d: 42, adVisits3d: 17 }] },
    });
  });
});
