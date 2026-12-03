import { describe, expect, it } from 'vitest';
import {
  AuditQueryError,
  auditQueryFromSearchParams,
  parseAuditQuery,
  scopeAuditView,
  toAuditFilter,
} from './query';
import type { AuditEntryView } from './types';

const NOW = new Date('2026-12-02T12:00:00.000Z');

describe('toAuditFilter', () => {
  it('defaults to the last 7 days', () => {
    const f = toAuditFilter(parseAuditQuery({}), NOW);
    expect(f.from?.toISOString()).toBe('2026-11-25T12:00:00.000Z');
    expect(f.to?.toISOString()).toBe(NOW.toISOString());
  });

  it.each([
    ['24h', '2026-12-01T12:00:00.000Z'],
    ['30d', '2026-11-02T12:00:00.000Z'],
    ['365d', '2025-12-02T12:00:00.000Z'],
  ])('range %s', (range, from) => {
    expect(toAuditFilter(parseAuditQuery({ range }), NOW).from?.toISOString()).toBe(from);
  });

  it('custom from/to override the range; plain dates are whole UTC days', () => {
    const f = toAuditFilter(parseAuditQuery({ range: '24h', from: '2026-10-01', to: '2026-10-02' }), NOW);
    expect(f.from?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(f.to?.toISOString()).toBe('2026-10-02T23:59:59.999Z');
    const iso = toAuditFilter(parseAuditQuery({ from: '2026-10-01T05:00:00Z' }), NOW);
    expect(iso.from?.toISOString()).toBe('2026-10-01T05:00:00.000Z');
    expect(iso.to?.toISOString()).toBe(NOW.toISOString());
  });

  it('rejects bad dates and inverted ranges', () => {
    expect(() => toAuditFilter(parseAuditQuery({ from: 'yesterday' }), NOW)).toThrow(AuditQueryError);
    expect(() => toAuditFilter(parseAuditQuery({ from: '2026-10-03', to: '2026-10-01' }), NOW)).toThrow(/before/);
  });

  it('passes the other filters through and maps action to a prefix', () => {
    const f = toAuditFilter(
      parseAuditQuery({
        actorKind: 'mcp',
        actorUserId: 'u1',
        apiKeyId: 'k1',
        action: 'page.',
        entityType: 'page',
        entityId: 'p1',
        q: ' hero ',
        cursor: 'c',
        limit: 20,
      }),
      NOW,
    );
    expect(f).toMatchObject({
      actorKind: 'mcp',
      actorUserId: 'u1',
      apiKeyId: 'k1',
      actionPrefix: 'page.',
      entityType: 'page',
      entityId: 'p1',
      q: 'hero',
      cursor: 'c',
      limit: 20,
    });
  });
});

describe('parseAuditQuery', () => {
  it('rejects unknown actor kinds, ranges and keys', () => {
    expect(() => parseAuditQuery({ actorKind: 'robot' })).toThrow(AuditQueryError);
    expect(() => parseAuditQuery({ range: '2d' })).toThrow(AuditQueryError);
    expect(() => parseAuditQuery({ nope: 'x' })).toThrow(AuditQueryError);
  });
});

describe('auditQueryFromSearchParams', () => {
  it('reads known params, drops empty ones, coerces limit', () => {
    const q = auditQueryFromSearchParams(new URLSearchParams('range=30d&entityType=page&entityId=p1&q=&limit=25&format=csv'));
    expect(q).toEqual({ range: '30d', entityType: 'page', entityId: 'p1', limit: 25 });
  });

  it('rejects a non-numeric limit', () => {
    expect(() => auditQueryFromSearchParams(new URLSearchParams('limit=abc'))).toThrow(AuditQueryError);
  });
});

function view(context: AuditEntryView['context']): AuditEntryView {
  return {
    id: 'a1',
    seq: '1',
    occurredAt: NOW.toISOString(),
    actorKind: 'session',
    actorUserId: 'u1',
    apiKeyId: null,
    agentActionId: null,
    actorLabel: 'Ann',
    ip: null,
    userAgent: null,
    action: 'domain.settings_changed',
    entityType: 'domain',
    entityId: 'd1',
    entityLabel: 'shop.test',
    summary: 'Changed shop.test',
    changes: null,
    context,
    requestPath: null,
  };
}

describe('scopeAuditView', () => {
  const context = {
    scoped: true,
    funnelIds: ['fA', 'fB'],
    pages: [
      { pageId: 'pA', url: 'https://shop.test/a', funnelId: 'fA', visits3d: 1, adVisits3d: 0 },
      { pageId: 'pB', url: 'https://shop.test/b', funnelId: 'fB', visits3d: 2, adVisits3d: 1 },
      { pageId: 'pN', url: 'https://shop.test/n', funnelId: null, visits3d: 3, adVisits3d: 0 },
    ],
  };

  it('keeps everything for readers who see all funnels', () => {
    expect(scopeAuditView(view(context), { all: true }).context).toEqual(context);
  });

  it('drops pages and funnel ids outside the reader funnels', () => {
    const out = scopeAuditView(view(context), { all: false, funnelIds: ['fA'] });
    expect(out.context?.funnelIds).toEqual(['fA']);
    expect(out.context?.pages.map((p) => p.pageId)).toEqual(['pA']);
  });

  it('leaves entries without context alone', () => {
    expect(scopeAuditView(view(null), { all: false, funnelIds: [] }).context).toBeNull();
  });
});
