import { describe, it, expect, vi, beforeEach } from 'vitest';

const rotate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/agent/probe/secret', () => ({ rotateProbeSecret: rotate }));

import { POST } from './probe-secret';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

function ctx(headers: Record<string, string> = {}) {
  return {
    request: new Request('http://test/api/settings/agent/probe-secret', { method: 'POST', headers }),
    params: {},
    locals: {},
  } as never;
}

const call = (features: string[], headers?: Record<string, string>, kind: 'user' | 'apiKey' = 'user') =>
  runWithContext(
    {
      tenantId: 'default',
      principal: { kind, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) } as never,
    },
    async () => POST(ctx(headers)),
  ) as Promise<Response>;

beforeEach(() => rotate.mockReset().mockResolvedValue('f'.repeat(64)));

describe('POST /api/settings/agent/probe-secret', () => {
  it('requires SETTINGS_AGENT', async () => {
    expect((await call(['SETTINGS_LLM'])).status).toBe(403);
    expect(rotate).not.toHaveBeenCalled();
  });

  it('refuses anything but a signed-in session', async () => {
    expect((await call(['SETTINGS_AGENT'], { authorization: 'Bearer ak_x' })).status).toBe(403);
    expect(rotate).not.toHaveBeenCalled();
  });

  it('rotates and never returns the secret', async () => {
    const res = await call(['SETTINGS_AGENT']);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rotatedAt?: unknown };
    expect(rotate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain('f'.repeat(64));
    expect(typeof body.rotatedAt).toBe('string');
  });
});
