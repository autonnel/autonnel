import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  row: { id: 'd1', host: 'shop.com', emailTransport: null as unknown },
  audit: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    domain: {
      findFirst: async () => h.row,
      update: async ({ data }: { data: { emailTransport: unknown } }) => ({ ...h.row, emailTransport: data.emailTransport }),
    },
  }),
}));
vi.mock('@/lib/email/domain-transport', () => ({
  TransportInputError: class extends Error {},
  buildStoredTransport: (input: { provider: string | null; apiToken?: string }) => (input.provider ? { ...input } : null),
  toTransportDto: (row: { emailTransport: { provider?: string; apiToken?: string } | null }) => ({
    source: row.emailTransport ? 'domain' : 'tenant',
    provider: row.emailTransport?.provider ?? null,
    accountId: '',
    apiToken: row.emailTransport?.apiToken ? `****${row.emailTransport.apiToken.slice(-2)}` : '',
    apiKey: '',
    region: '',
    accessKeyId: '',
    secretAccessKey: '',
  }),
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  recordDomainSettings: async (domainId: string, before: Record<string, unknown>, after: Record<string, unknown>, host?: string) =>
    h.audit.push({ domainId, before, after, host }),
}));

import { saveDomainEmailTransport } from './domain-settings';

beforeEach(() => {
  h.audit.length = 0;
});

describe('saveDomainEmailTransport audit entry', () => {
  it('records the email tab fields from the masked view', async () => {
    await saveDomainEmailTransport('d1', { provider: 'resend', apiToken: 'tok-12' } as never);
    expect(h.audit).toHaveLength(1);
    expect(h.audit[0]).toMatchObject({
      domainId: 'd1',
      host: 'shop.com',
      before: expect.objectContaining({ 'email.provider': null, 'email.source': 'tenant' }),
      after: expect.objectContaining({ 'email.provider': 'resend', 'email.source': 'domain', 'email.apiToken': '****12' }),
    });
    expect(JSON.stringify(h.audit)).not.toContain('tok-12');
  });
});
