import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from './types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  snapshot: vi.fn(),
  findFunnel: vi.fn(),
  findDomain: vi.fn(),
}));
vi.mock('./record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
  snapshotAuditPages: h.snapshot,
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ funnel: { findFirst: h.findFunnel }, domain: { findFirst: h.findDomain } }),
}));

import { auditFunnelBefore, auditPagesBefore, recordDomainSettings } from './snapshot';

beforeEach(() => {
  h.entries.length = 0;
  vi.clearAllMocks();
  // The failure paths log a warning by design.
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('audit snapshots', () => {
  it('auditPagesBefore keeps the refs, and falls back to ids when the lookup fails', async () => {
    h.snapshot.mockResolvedValueOnce([{ pageId: 'p1', url: 'https://a.com/x', funnelIds: [] }]);
    expect(await auditPagesBefore(['p1', 'p1'])).toEqual({ pageIds: ['p1'], pageRefs: [{ pageId: 'p1', url: 'https://a.com/x', funnelIds: [] }] });
    h.snapshot.mockRejectedValueOnce(new Error('db down'));
    expect(await auditPagesBefore(['p1'])).toEqual({ pageIds: ['p1'] });
    expect(await auditPagesBefore([])).toEqual({ pageIds: [] });
  });

  it('auditFunnelBefore reads the step pages and tolerates failures', async () => {
    h.findFunnel.mockResolvedValueOnce({ name: 'Main', steps: [{ pageId: 'p1' }, { pageId: 'p2' }, { pageId: 'p1' }] });
    expect(await auditFunnelBefore('f1')).toEqual({ name: 'Main', pageIds: ['p1', 'p2'] });
    h.findFunnel.mockRejectedValueOnce(new Error('db down'));
    expect(await auditFunnelBefore('f1')).toEqual({ name: null, pageIds: [] });
  });

  it('recordDomainSettings writes nothing without changes and lists the changed tabs', async () => {
    h.findDomain.mockResolvedValue({ host: 'shop.com', pages: [{ pageId: 'p1' }] });
    await recordDomainSettings('d1', { 'branding.storeName': 'A' }, { 'branding.storeName': 'A' });
    expect(h.entries).toEqual([]);
    await recordDomainSettings('d1', { 'branding.storeName': 'A', 'email.fromName': null }, { 'branding.storeName': 'B', 'email.fromName': 'X' });
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'domain.settings_changed', entityId: 'd1', entityLabel: 'shop.com', summary: 'Changed branding, email settings of shop.com', context: { pageIds: ['p1'] } }),
    ]);
  });
});
