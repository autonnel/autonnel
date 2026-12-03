import { describe, it, expect } from 'vitest';
import { auditVisibilityWhere, isAuditEntryVisible } from './visibility';

const onlyA = { all: false as const, funnelIds: ['fA'] };

describe('audit visibility', () => {
  it('shows everything to readers who see all funnels', () => {
    expect(auditVisibilityWhere({ all: true })).toBeNull();
    expect(isAuditEntryVisible({ scoped: true, funnelIds: ['fB'], pages: [] }, { all: true })).toBe(true);
  });

  it('hides entries about funnel B pages from a funnel A reader', () => {
    expect(isAuditEntryVisible({ scoped: true, funnelIds: ['fB'], pages: [] }, onlyA)).toBe(false);
    expect(isAuditEntryVisible({ scoped: true, funnelIds: ['fB', 'fA'], pages: [] }, onlyA)).toBe(true);
  });

  it('hides page entries outside every funnel and entries without a context from restricted readers', () => {
    expect(isAuditEntryVisible({ scoped: true, funnelIds: [], pages: [] }, onlyA)).toBe(false);
    expect(isAuditEntryVisible(null, onlyA)).toBe(false);
  });

  it('shows tenant-wide entries to restricted readers', () => {
    expect(isAuditEntryVisible({ scoped: false, funnelIds: [], pages: [] }, onlyA)).toBe(true);
  });

  it('builds a filter that matches tenant-wide entries or any visible funnel', () => {
    expect(auditVisibilityWhere({ all: false, funnelIds: ['fA', 'fC'] })).toEqual({
      OR: [
        { context: { path: ['scoped'], equals: false } },
        { context: { path: ['funnelIds'], array_contains: ['fA'] } },
        { context: { path: ['funnelIds'], array_contains: ['fC'] } },
      ],
    });
    expect(auditVisibilityWhere({ all: false, funnelIds: [] })).toEqual({
      OR: [{ context: { path: ['scoped'], equals: false } }],
    });
  });
});
