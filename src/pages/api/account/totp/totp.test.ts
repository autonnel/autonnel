import { describe, it, expect, vi, beforeEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));

let principal: unknown = null;
const store: { row: { userId: string; secretEnc: string; enrolledAt: Date } | null } = { row: null };

vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  getPrincipal: () => principal,
  ForbiddenError: class extends Error {},
}));
vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    user: { findUnique: async () => ({ email: 'a@b.com' }) },
    userTotp: {
      findUnique: async () => store.row,
      create: async ({ data }: { data: { userId: string; secretEnc: string } }) => (store.row = { ...data, enrolledAt: new Date() }),
      update: async ({ data }: { data: { secretEnc: string } }) => (store.row = { ...store.row!, ...data }),
    },
  }),
}));

import { GET, POST } from './index';
import { POST as SECRET } from './secret';
import { totpCode } from '@/lib/auth/totp';

const ctx = (method: string, body?: unknown) =>
  ({
    request: new Request('https://shop.example/api/account/totp', {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url: new URL('https://shop.example/api/account/totp'),
    params: {},
    locals: {},
  }) as never;

beforeEach(() => {
  store.row = null;
  principal = { kind: 'user', userId: 'u1', tenantId: 't', permissions: new Set() };
});

describe('account authenticator routes', () => {
  it('reject an API key', async () => {
    principal = { kind: 'apiClient', apiKeyId: 'k', tenantId: 't', permissions: new Set(), writeAccess: true };
    expect(((await GET(ctx('GET'))) as Response).status).toBe(403);
    expect(((await SECRET(ctx('POST'))) as Response).status).toBe(403);
    expect(((await POST(ctx('POST', { secret: 'A', code: '1' }))) as Response).status).toBe(403);
  });

  it('enroll with a fresh secret and report the status', async () => {
    const s = (await ((await SECRET(ctx('POST'))) as Response).json()) as { secret: string; otpauthUrl: string };
    expect(s.otpauthUrl).toContain('otpauth://totp/shop.example:a%40b.com');
    const res = (await POST(ctx('POST', { secret: s.secret, code: totpCode(s.secret) }))) as Response;
    expect(res.status).toBe(200);
    const status = (await ((await GET(ctx('GET'))) as Response).json()) as { enrolled: boolean };
    expect(status.enrolled).toBe(true);
  });

  it('refuse a second enrollment without the current code', async () => {
    const s = (await ((await SECRET(ctx('POST'))) as Response).json()) as { secret: string };
    await POST(ctx('POST', { secret: s.secret, code: totpCode(s.secret) }));
    const res = (await POST(ctx('POST', { secret: s.secret, code: totpCode(s.secret) }))) as Response;
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('ALREADY_ENROLLED');
  });
});
