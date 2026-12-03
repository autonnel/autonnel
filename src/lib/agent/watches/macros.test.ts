import { describe, expect, it } from 'vitest';
import type { AuditEntryView } from '@/lib/audit/types';
import { eventMacroErrors, itemMacroErrors, itemMacroMissing, resolveEventMacros, resolveWatchArgs, usesEventMacro, usesItemMacro } from './macros';

const entry: AuditEntryView = {
  id: 'a1',
  seq: '42',
  occurredAt: '2026-12-02T10:00:00.000Z',
  actorKind: 'session',
  actorUserId: 'u1',
  apiKeyId: null,
  agentActionId: null,
  actorLabel: 'Ann',
  ip: null,
  userAgent: null,
  action: 'page.deleted',
  entityType: 'page',
  entityId: 'p1',
  entityLabel: 'Landing',
  summary: 'Deleted page Landing',
  changes: null,
  context: { scoped: true, funnelIds: ['f1'], pages: [{ pageId: 'p1', url: 'https://a.co/lp', funnelId: 'f1', visits3d: 120, adVisits3d: 80 }] },
  requestPath: null,
};

describe('resolveEventMacros', () => {
  it('replaces whole-string $event macros, including nested and context paths', () => {
    const args = {
      pageId: '$event.context.pages.0.pageId',
      label: '$event.entityLabel',
      nested: { list: ['$event.action', '$event.actorUserId', 'keep $event.entityId'] },
      at: '$event.occurredAt',
      type: '$event.entityType',
      day: '$today',
      n: 3,
    };
    expect(resolveEventMacros(args, entry)).toEqual({
      pageId: 'p1',
      label: 'Landing',
      nested: { list: ['page.deleted', 'u1', 'keep $event.entityId'] },
      at: '2026-12-02T10:00:00.000Z',
      type: 'page',
      day: '$today',
      n: 3,
    });
  });

  it('gives null for a path the entry does not have', () => {
    expect(resolveEventMacros({ a: '$event.context.pages.3.pageId', b: '$event.entityId' }, { ...entry, entityId: null, context: null })).toEqual({ a: null, b: null });
  });
});

describe('macro checks', () => {
  it('detects and validates $event macros', () => {
    expect(usesEventMacro({ a: ['$event.entityId'] })).toBe(true);
    expect(usesEventMacro({ a: 'x' })).toBe(false);
    expect(eventMacroErrors({ a: '$event.entityId', b: '$event.context.pages.0.url' })).toEqual([]);
    expect(eventMacroErrors({ a: '$event.ip', b: ['$event'] })).toEqual(['"$event.ip"', '"$event"']);
  });
});

describe('resolveWatchArgs', () => {
  it('resolves dates before $event, and only scalars', () => {
    const tricky = { ...entry, entityLabel: '$today-1' };
    const out = resolveWatchArgs({ label: '$event.entityLabel', day: '$today', pages: '$event.context.pages', n: '$event.context.pages.0.visits3d' }, new Date('2026-12-02T18:00:00Z'), 'Asia/Shanghai', tricky);
    expect(out).toEqual({ label: '$today-1', day: '2026-12-03', pages: null, n: 120 });
  });
});

describe('$item macros', () => {
  const item = { pageId: 'p1', url: 'https://shop.example/a', visits: 3, nested: { host: 'shop.example' }, tags: ['x'], label: '$today' };

  it('resolve to the item scalars after date macros; objects, arrays and missing fields give null', () => {
    const out = resolveWatchArgs(
      { url: '$item.url', n: '$item.visits', host: '$item.nested.host', tags: '$item.tags', none: '$item.missing', label: '$item.label', day: '$today' },
      new Date('2026-12-02T18:00:00Z'),
      'UTC',
      undefined,
      item,
    );
    expect(out).toEqual({ url: 'https://shop.example/a', n: 3, host: 'shop.example', tags: null, none: null, label: '$today', day: '2026-12-02' });
  });

  it('are detected, validated and reported missing', () => {
    expect(usesItemMacro({ a: ['$item.url'] })).toBe(true);
    expect(usesItemMacro({ a: '$items' })).toBe(false);
    expect(itemMacroErrors({ a: '$item', b: '$item.', c: '$item.url' })).toEqual(['"$item"', '"$item."']);
    expect(itemMacroMissing({ url: '$item.url' }, item)).toBe(false);
    expect(itemMacroMissing({ url: '$item.nextStepUrl' }, item)).toBe(true);
    expect(itemMacroMissing({ url: 'https://x' }, item)).toBe(false);
  });
});
