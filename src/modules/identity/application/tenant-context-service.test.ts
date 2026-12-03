import { describe, it, expect, vi } from 'vitest';
import { TenantContextService, acceptsApiKey } from './tenant-context-service';
import { getCurrentPrincipal } from '../infra/als-tenant-context';
import { PermissionSet } from '../domain/permission-set';
import { toFeatureKey } from '../domain/feature-key';
import { toTenantId } from '../../shared-kernel/tenant-id';

const apiPrincipal = {
  kind: 'apiClient' as const,
  apiKeyId: 'k1',
  tenantId: toTenantId('default'),
  writeAccess: false,
  permissions: PermissionSet.of([toFeatureKey('API_KEYS'), toFeatureKey('SETTINGS_DOMAINS')]),
};

function service() {
  const apiAuth = { authenticate: vi.fn().mockResolvedValue(apiPrincipal) };
  const sessionAuth = { authenticateSession: vi.fn().mockResolvedValue(null) };
  const hostResolver = { resolveFromHost: vi.fn().mockResolvedValue(null) };
  return { svc: new TenantContextService(sessionAuth as any, apiAuth as any, hostResolver as any), apiAuth };
}

const request = (path: string) =>
  new Request(`https://admin.example.com${path}`, { headers: { authorization: 'Bearer ak_abc.secret' } });

describe('acceptsApiKey', () => {
  it('accepts only the external API surface', () => {
    expect(acceptsApiKey('/api/mcp')).toBe(true);
    expect(acceptsApiKey('/api/v1.1/domains')).toBe(true);
    expect(acceptsApiKey('/api/v1.1/domains/d1/settings')).toBe(true);
    expect(acceptsApiKey('/api/api-keys')).toBe(false);
    expect(acceptsApiKey('/api/settings/domains/d1')).toBe(false);
    expect(acceptsApiKey('/api/mcp-other')).toBe(false);
    expect(acceptsApiKey('/api/v1.10/x')).toBe(false);
  });
});

describe('TenantContextService.establish', () => {
  it('binds a Bearer key as the principal on external routes', async () => {
    const { svc, apiAuth } = service();
    const principal = await svc.establish(request('/api/v1.1/domains'), async () => getCurrentPrincipal());
    expect(principal).toBe(apiPrincipal);
    expect(apiAuth.authenticate).toHaveBeenCalledWith('Bearer ak_abc.secret');
  });

  it('ignores a Bearer key on admin routes, leaving no principal', async () => {
    const { svc, apiAuth } = service();
    for (const path of ['/api/api-keys', '/api/settings/domains/d1', '/settings']) {
      expect(await svc.establish(request(path), async () => getCurrentPrincipal())).toBeNull();
    }
    expect(apiAuth.authenticate).not.toHaveBeenCalled();
  });
});
