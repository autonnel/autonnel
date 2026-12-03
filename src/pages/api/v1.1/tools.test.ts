import { describe, it, expect, vi } from 'vitest';
const access = vi.hoisted(() => ({
  current: { mcpEnabled: true, restEnabled: true, instructions: "", toolNotes: {} as Record<string, string> },
}));
vi.mock("@/lib/agent-access/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/agent-access/config")>()),
  getAgentAccess: async () => access.current,
}));


vi.mock('@/lib/services/page-import/cf-browser-rendering', async (orig) => ({
  ...(await orig<typeof import('@/lib/services/page-import/cf-browser-rendering')>()),
  getBrowserRenderingCredentials: async () => null,
}));

vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({
    apiAuth: {
      authenticate: async (header: string | null) => {
        if (!header) return null;
        const { PermissionSet } = await import('@/modules/identity/domain/permission-set');
        return { kind: 'apiClient', apiKeyId: 'k1', tenantId: 'default', writeAccess: false, permissions: PermissionSet.of([]) };
      },
    },
  }),
}));

import { GET } from './tools';
import { allToolDefinitions } from '@/composition/mcp/tools';

function ctx(auth: boolean) {
  const url = new URL('http://test/api/v1.1/tools');
  return {
    request: new Request(url, { headers: auth ? { authorization: 'Bearer sk_test' } : {} }),
    locals: {},
    params: {},
    url,
  } as never;
}

describe('GET /api/v1.1/tools', () => {
  it('requires an api key', async () => {
    const res = (await GET(ctx(false))) as Response;
    expect(res.status).toBe(401);
  });

  it('describes every tool with its REST route and JSON Schema', async () => {
    const res = (await GET(ctx(true))) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      tools: { name: string; method: string; path: string; writeAccess: boolean; inputSchema: { type: string; properties?: Record<string, unknown> } }[];
    };
    const flags = await Promise.all(allToolDefinitions().map(async (t) => (await t.isAvailable?.()) ?? true));
    const available = allToolDefinitions().filter((_, i) => flags[i]).map((t) => t.name);
    expect(body.tools.map((t) => t.name)).toEqual(available);
    expect(available).toContain('probe_url');
    expect(available).not.toContain('render_page');
    for (const t of body.tools) {
      expect(t.method, t.name).toMatch(/^(GET|POST|PUT|PATCH|DELETE)$/);
      expect(t.path, t.name).toMatch(/^\/api\/v1\.1\//);
      expect(t.inputSchema.type, t.name).toBe('object');
    }
    const getPage = body.tools.find((t) => t.name === 'get_page')!;
    expect(getPage).toMatchObject({ method: 'GET', path: '/api/v1.1/pages/:pageId', writeAccess: false });
    expect(getPage.inputSchema.properties).toHaveProperty('pageId');
    const createPage = body.tools.find((t) => t.name === 'create_page')!;
    expect(createPage.writeAccess).toBe(true);
    expect(JSON.stringify(createPage.inputSchema)).toContain('checkout');
  });
});

describe('GET /api/v1.1/tools operator instructions', () => {
  it('returns the general instructions and composed descriptions', async () => {
    access.current = { mcpEnabled: true, restEnabled: true, instructions: 'House rules', toolNotes: { get_page: 'Note' } };
    try {
      const res = (await GET(ctx(true))) as Response;
      const body = (await res.json()) as { instructions: string; tools: { name: string; description: string }[] };
      expect(body.instructions).toBe('House rules');
      const builtIn = allToolDefinitions().find((t) => t.name === 'get_page')!.description;
      expect(body.tools.find((t) => t.name === 'get_page')!.description).toBe(`${builtIn}\n\nOperator instructions: Note`);
    } finally {
      access.current = { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} };
    }
  });
});
