import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntryView } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  list: vi.fn(),
  exportRows: vi.fn(),
  visible: vi.fn(),
}));

vi.mock('@/lib/audit/repository', async (orig) => ({
  ...(await orig<typeof import('@/lib/audit/repository')>()),
  makeAuditRepository: () => ({ list: h.list, exportRows: h.exportRows }),
}));
vi.mock('@/lib/policy/visible-funnels', () => ({ resolveVisibleFunnels: (u: { id: string }) => h.visible(u) }));

import { GET as ListGet } from './index';
import { GET as ExportGet } from './export';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

function entry(over: Partial<AuditEntryView> = {}): AuditEntryView {
  return {
    id: 'a1',
    seq: '1',
    occurredAt: '2026-12-01T10:00:00.000Z',
    actorKind: 'session',
    actorUserId: 'u1',
    apiKeyId: null,
    agentActionId: null,
    actorLabel: 'Ann',
    ip: '1.2.3.4',
    userAgent: 'ua',
    action: 'domain.settings_changed',
    entityType: 'domain',
    entityId: 'd1',
    entityLabel: 'shop.test',
    summary: 'Changed shop.test',
    changes: [{ field: 'branding.storeName', before: 'A', after: 'B' }],
    context: {
      scoped: true,
      funnelIds: ['fA', 'fB'],
      pages: [
        { pageId: 'pA', url: 'https://shop.test/a', funnelId: 'fA', visits3d: 1, adVisits3d: 0 },
        { pageId: 'pB', url: 'https://shop.test/b', funnelId: 'fB', visits3d: 1, adVisits3d: 0 },
      ],
    },
    requestPath: '/api/settings/domains/d1',
    ...over,
  };
}

const ctx = (path: string) => {
  const url = new URL(`http://test${path}`);
  return { request: new Request(url), params: {}, locals: {}, url } as never;
};

const call = (route: typeof ListGet, path: string, features: string[] = ['SETTINGS_AUDIT']) =>
  runWithContext(
    {
      tenantId: 'default',
      principal: { kind: 'user' as const, userId: 'u9', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) },
    },
    async () => route(ctx(path)),
  ) as Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  h.visible.mockResolvedValue({ all: true });
  h.list.mockResolvedValue({ rows: [entry()], nextCursor: 'next' });
  h.exportRows.mockResolvedValue([entry()]);
});

describe('GET /api/audit-log', () => {
  it('requires SETTINGS_AUDIT', async () => {
    expect((await call(ListGet, '/api/audit-log', ['SETTINGS_LOGS'])).status).toBe(403);
    expect(h.list).not.toHaveBeenCalled();
  });

  it('passes the filters and the reader visibility to the repository', async () => {
    h.visible.mockResolvedValue({ all: false, funnelIds: ['fA'] });
    const res = await call(
      ListGet,
      '/api/audit-log?range=30d&actorKind=mcp&apiKeyId=k1&action=page.&entityType=page&entityId=p1&q=hero&cursor=c1&limit=500',
    );
    expect(res.status).toBe(200);
    expect(h.visible).toHaveBeenCalledWith({ id: 'u9' });
    const [filter, viewer] = h.list.mock.calls[0];
    expect(filter).toMatchObject({
      actorKind: 'mcp',
      apiKeyId: 'k1',
      actionPrefix: 'page.',
      entityType: 'page',
      entityId: 'p1',
      q: 'hero',
      cursor: 'c1',
      limit: 500,
    });
    expect((filter.to as Date).getTime() - (filter.from as Date).getTime()).toBe(30 * 86_400_000);
    expect(viewer).toEqual({ visible: { all: false, funnelIds: ['fA'] } });
  });

  it('hides pages of funnels the reader cannot see', async () => {
    h.visible.mockResolvedValue({ all: false, funnelIds: ['fA'] });
    const body: any = await (await call(ListGet, '/api/audit-log')).json();
    expect(body.nextCursor).toBe('next');
    expect(body.rows[0].context.pages.map((p: any) => p.pageId)).toEqual(['pA']);
    expect(body.rows[0].context.funnelIds).toEqual(['fA']);
    expect(body.range.from).toMatch(/^\d{4}-/);
  });

  it('answers 400 for a bad query', async () => {
    const res = await call(ListGet, '/api/audit-log?actorKind=robot');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/actorKind/);
  });
});

describe('GET /api/audit-log/export', () => {
  it('requires SETTINGS_AUDIT', async () => {
    expect((await call(ExportGet, '/api/audit-log/export', ['SETTINGS_LOGS'])).status).toBe(403);
    expect(h.exportRows).not.toHaveBeenCalled();
  });

  it('returns a CSV of the filtered view, capped at 10,000 rows', async () => {
    h.visible.mockResolvedValue({ all: false, funnelIds: ['fA'] });
    const res = await call(ExportGet, '/api/audit-log/export?from=2026-11-01&to=2026-11-30&entityType=domain&cursor=ignored&limit=5');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="audit-log-2026-11-01-to-2026-11-30.csv"');
    const [filter, viewer, max] = h.exportRows.mock.calls[0];
    expect(filter.entityType).toBe('domain');
    expect(filter.cursor).toBeUndefined();
    expect(filter.limit).toBeUndefined();
    expect(viewer).toEqual({ visible: { all: false, funnelIds: ['fA'] } });
    expect(max).toBe(10_001);
    expect(res.headers.get('x-audit-export-truncated')).toBeNull();
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text.split('\r\n')[0]).toContain('Time (UTC),Channel,Actor');
    expect(text).toContain('https://shop.test/a');
    expect(text).not.toContain('https://shop.test/b');
  });

  it('flags a truncated export and keeps the newest 10,000 rows', async () => {
    h.exportRows.mockResolvedValue(Array.from({ length: 10_001 }, (_, i) => entry({ id: `a${i}`, summary: `Change ${i}` })));
    const res = await call(ExportGet, '/api/audit-log/export?range=365d');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-audit-export-truncated')).toBe('true');
    const text = await res.text();
    expect(text).toContain('Change 9999');
    expect(text).not.toContain('Change 10000');
  });

  it('answers 400 for an inverted range', async () => {
    expect((await call(ExportGet, '/api/audit-log/export?from=2026-11-30&to=2026-11-01')).status).toBe(400);
  });
});
