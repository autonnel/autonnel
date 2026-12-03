import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

// The domain Email tab save, from the composition function through the real transport mapping and
// the real domain settings diff down to recordAudit: credentials never reach the entry.
const h = vi.hoisted(() => ({
  row: { id: 'd1', host: 'shop.com', emailTransport: null as unknown },
  entries: [] as AuditEntryInput[],
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    domain: {
      findFirst: async () => h.row,
      update: async ({ data }: { data: { emailTransport: unknown } }) => {
        h.row = { ...h.row, emailTransport: data.emailTransport };
        return h.row;
      },
    },
  }),
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ domain: { findFirst: async () => ({ host: 'shop.com', pages: [{ pageId: 'p1' }] }) } }),
}));
vi.mock('@/lib/config/get-config', () => ({ getConfig: async () => undefined }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));

import { saveDomainEmailTransport } from './domain-settings';

beforeEach(() => {
  h.entries.length = 0;
  h.row = { id: 'd1', host: 'shop.com', emailTransport: null };
});

describe('domain Email tab transport save', () => {
  it('one domain.settings_changed entry with the credentials redacted', async () => {
    await saveDomainEmailTransport('d1', { provider: 'SES', region: 'us-east-1', accessKeyId: 'AKIAEXAMPLE1234', secretAccessKey: 'SESSECRETVALUE99' } as never);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'domain.settings_changed', entityType: 'domain', entityId: 'd1', entityLabel: 'shop.com' });
    expect(h.entries[0].changes).toContainEqual({ field: 'email.secretAccessKey', before: '[redacted]', after: '[redacted]' });
    expect(h.entries[0].changes).toContainEqual(expect.objectContaining({ field: 'email.provider', after: 'SES' }));
    expect(JSON.stringify(h.entries)).not.toMatch(/SESSECRETVALUE99|ALUE99/);
  });
});
