import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/services/credentials-crypto', () => ({
  decryptCredentials: (v: string) => JSON.parse(v),
  encryptCredentials: (v: unknown) => JSON.stringify(v),
}));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({}) }));
vi.mock('@/lib/config/get-config', () => ({ getConfig: async () => null }));
vi.mock('@/lib/branding/domain-identity', () => ({ findTenantDomain: async () => null }));

import { buildStoredTransport, TransportInputError } from './domain-transport';

const creds = (stored: { credentials: string } | null) => (stored ? JSON.parse(stored.credentials) : null);

describe('buildStoredTransport', () => {
  it('stores the Cloudflare binding as empty credentials', () => {
    const stored = buildStoredTransport({ provider: 'CLOUDFLARE', accountId: '', apiToken: '' }, null);
    expect(stored?.provider).toBe('CLOUDFLARE');
    expect(creds(stored)).toEqual({});
  });

  it('keeps a stored secret when the field is left blank', () => {
    const prev = { provider: 'RESEND', credentials: JSON.stringify({ apiKey: 're_old' }) };
    expect(creds(buildStoredTransport({ provider: 'RESEND', apiKey: '' }, prev))).toEqual({ apiKey: 're_old' });
    expect(creds(buildStoredTransport({ provider: 'RESEND', apiKey: 're_new' }, prev))).toEqual({ apiKey: 're_new' });
  });

  it('does not carry a secret across providers', () => {
    const prev = { provider: 'CLOUDFLARE', credentials: JSON.stringify({ accountId: 'a', apiToken: 't' }) };
    expect(() => buildStoredTransport({ provider: 'RESEND' }, prev)).toThrow(TransportInputError);
  });

  it('requires a token for the Cloudflare REST API', () => {
    expect(() => buildStoredTransport({ provider: 'CLOUDFLARE', accountId: 'acc' }, null)).toThrow('both an account ID and an API token');
    const prev = { provider: 'CLOUDFLARE', credentials: JSON.stringify({ accountId: 'acc', apiToken: 'tok' }) };
    expect(creds(buildStoredTransport({ provider: 'CLOUDFLARE', accountId: 'acc' }, prev))).toEqual({ accountId: 'acc', apiToken: 'tok' });
  });

  it('removes the transport for a null provider and rejects unknown ones', () => {
    expect(buildStoredTransport({ provider: null }, null)).toBeNull();
    expect(() => buildStoredTransport({ provider: 'SMTP' as never }, null)).toThrow('Unsupported provider');
  });

  it('stores SES credentials, keeps a blank or masked secret, and validates the region', () => {
    const stored = buildStoredTransport({ provider: 'SES', region: ' US-East-1 ', accessKeyId: 'AK', secretAccessKey: 'sk' }, null);
    expect(stored?.provider).toBe('SES');
    expect(creds(stored)).toEqual({ region: 'us-east-1', accessKeyId: 'AK', secretAccessKey: 'sk' });
    expect(creds(buildStoredTransport({ provider: 'SES', region: 'eu-west-1', accessKeyId: 'AK2' }, stored))).toEqual({ region: 'eu-west-1', accessKeyId: 'AK2', secretAccessKey: 'sk' });
    expect(creds(buildStoredTransport({ provider: 'SES', region: 'us-east-1', accessKeyId: 'AK', secretAccessKey: 'sk••••••••' }, stored)).secretAccessKey).toBe('sk');
    expect(() => buildStoredTransport({ provider: 'SES', region: 'us-east-1', accessKeyId: 'AK' }, null)).toThrow('requires a region');
    expect(() => buildStoredTransport({ provider: 'SES', region: 'evil.com', accessKeyId: 'AK', secretAccessKey: 'sk' }, null)).toThrow('Invalid AWS region');
  });
});
