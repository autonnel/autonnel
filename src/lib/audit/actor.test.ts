import { describe, it, expect } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { requestAuditActor } from './actor';

const perms = PermissionSet.of([]);
const user = { kind: 'user' as const, userId: 'u1', tenantId: 't', permissions: perms };
const key = { kind: 'apiClient' as const, apiKeyId: 'k1', userId: 'u1', tenantId: 't', permissions: perms, writeAccess: true };

function req(path: string, headers: Record<string, string> = {}) {
  return new Request(`https://admin.example.com${path}?token=secret`, { headers: { 'user-agent': 'UA/1', ...headers } });
}

describe('requestAuditActor', () => {
  it('is a session actor for a signed-in user, with the path but not the query', () => {
    expect(requestAuditActor(user, req('/api/pages/p1'))).toEqual({ kind: 'session', userId: 'u1', userAgent: 'UA/1', requestPath: '/api/pages/p1' });
  });

  it('is mcp or rest for an API key, with the key id', () => {
    expect(requestAuditActor(key, req('/api/mcp'))).toMatchObject({ kind: 'mcp', userId: 'u1', apiKeyId: 'k1' });
    expect(requestAuditActor(key, req('/api/v1.1/pages'))).toMatchObject({ kind: 'rest', apiKeyId: 'k1' });
    expect(requestAuditActor(key, req('/api/v1.1/media/upload'))).toMatchObject({ kind: 'rest' });
  });

  it('is cron for the cron endpoints and system for anything else unauthenticated', () => {
    expect(requestAuditActor(null, req('/api/cron/postbacks')).kind).toBe('cron');
    expect(requestAuditActor(null, req('/api/shop/cart')).kind).toBe('system');
  });

  it('records a trusted client ip and truncates long values', () => {
    const prev = process.env.TRUSTED_PROXY;
    process.env.TRUSTED_PROXY = 'cloudflare';
    try {
      const actor = requestAuditActor(user, req('/x', { 'cf-connecting-ip': '9.9.9.9', 'user-agent': 'U'.repeat(1000) }));
      expect(actor.ip).toBe('9.9.9.9');
      expect(actor.userAgent).toHaveLength(256);
    } finally {
      process.env.TRUSTED_PROXY = prev;
    }
  });

  it('omits the ip when it cannot be attributed', () => {
    expect(requestAuditActor(user, req('/x'))).not.toHaveProperty('ip');
  });
});
