import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  access: { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} as Record<string, string> },
}));

vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({
    apiAuth: {
      authenticate: async (header: string | null) => {
        if (!header?.startsWith('Bearer ')) return null;
        const { PermissionSet } = await import('@/modules/shared-kernel/permission-set');
        return { kind: 'apiClient', apiKeyId: 'k1', tenantId: 'default', writeAccess: true, permissions: PermissionSet.of([]) };
      },
    },
  }),
}));
vi.mock('@/lib/agent-access/config', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent-access/config')>()),
  getAgentAccess: async () => state.access,
}));

import { withApiPrincipal, apiChannelOf } from './external-auth';
import { getAuditActor } from '@/lib/tenant/context';

function ctx(path: string, auth = true) {
  const url = `https://x.test${path}`;
  return {
    request: new Request(url, { method: 'POST', headers: auth ? { authorization: 'Bearer k' } : {} }),
    url: new URL(url),
    locals: {},
    params: {},
  } as never;
}

async function call(path: string, auth = true) {
  const fn = vi.fn(async () => new Response('ok'));
  const res = (await withApiPrincipal(ctx(path, auth), fn)) as Response;
  return { res, fn };
}

describe('apiChannelOf', () => {
  it('classifies MCP, REST and the upload exception', () => {
    expect(apiChannelOf('/api/mcp')).toBe('mcp');
    expect(apiChannelOf('/api/v1.1/tools')).toBe('rest');
    expect(apiChannelOf('/api/v1.1/pages/abc')).toBe('rest');
    expect(apiChannelOf('/api/v1.1/media/upload')).toBeNull();
    expect(apiChannelOf('/api/funnels')).toBeNull();
  });

  it('classifies percent-encoded spellings the router decodes', () => {
    expect(apiChannelOf('/api/%6Dcp')).toBe('mcp');
    expect(apiChannelOf('/api/v1%2E1/pages')).toBe('rest');
    expect(apiChannelOf('/api/v1.1/media/%75pload')).toBeNull();
  });
});

describe('withApiPrincipal channel switch', () => {
  beforeEach(() => {
    state.access = { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} };
  });

  it('runs both channels when both are on', async () => {
    expect((await call('/api/v1.1/tools')).fn).toHaveBeenCalled();
    expect((await call('/api/mcp')).fn).toHaveBeenCalled();
  });

  it('blocks REST with a pointer to MCP when REST is off', async () => {
    state.access.restEnabled = false;
    const { res, fn } = await call('/api/v1.1/tools');
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(body.error.code).toBe('rest_disabled');
    expect(body.error.type).toBe('permission_error');
    expect(body.error.message).toContain('https://x.test/api/mcp');
    expect(fn).not.toHaveBeenCalled();
  });

  it('keeps media upload open when REST is off', async () => {
    state.access.restEnabled = false;
    expect((await call('/api/v1.1/media/upload')).fn).toHaveBeenCalled();
  });

  it('blocks MCP with a JSON-RPC error pointing to REST when MCP is off', async () => {
    state.access.mcpEnabled = false;
    const { res, fn } = await call('/api/mcp');
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(body.jsonrpc).toBe('2.0');
    expect(body.id).toBeNull();
    expect(body.error.message).toContain('https://x.test/api/v1.1/tools');
    expect(fn).not.toHaveBeenCalled();
  });

  it('blocks a percent-encoded MCP path when MCP is off', async () => {
    state.access.mcpEnabled = false;
    const { res, fn } = await call('/api/%6Dcp');
    expect(res.status).toBe(403);
    expect(fn).not.toHaveBeenCalled();
  });

  it('answers 401 before revealing the switch', async () => {
    state.access.restEnabled = false;
    const { res } = await call('/api/v1.1/tools', false);
    expect(res.status).toBe(401);
  });
});

describe('withApiPrincipal audit actor', () => {
  it('runs the handler as an mcp or rest actor carrying the key id', async () => {
    state.access = { ...state.access, mcpEnabled: true, restEnabled: true };
    const seen: unknown[] = [];
    for (const path of ['/api/mcp', '/api/v1.1/pages']) {
      await withApiPrincipal(ctx(path), async () => {
        seen.push(getAuditActor());
        return new Response('ok');
      });
    }
    expect(seen).toEqual([
      expect.objectContaining({ kind: 'mcp', apiKeyId: 'k1', requestPath: '/api/mcp' }),
      expect.objectContaining({ kind: 'rest', apiKeyId: 'k1', requestPath: '/api/v1.1/pages' }),
    ]);
  });
});
