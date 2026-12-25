import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@/lib/agent-access/config', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent-access/config')>()),
  getAgentAccess: async () => ({ mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: { demo_tag_things: 'Ask first.' } }),
}));
vi.mock('@/composition/plugin-runtime', () => ({ makePluginRuntime: (name: string, locals: unknown) => ({ name, locals }) }));
vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({ apiAuth: { authenticate: async () => principal(['DEMO_EDIT']) } }),
}));

import { registerPlugins } from '@/integration/register-plugins';
import { resetUiAndPolicyRegistry } from '@/lib/plugins/registry';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { GET as listTools } from '@/pages/api/v1.1/tools';
import { makeMcpServer } from './make-mcp';

function principal(features: string[], writeAccess = true) {
  return { kind: 'apiClient' as const, apiKeyId: 'k1', userId: 'u1', tenantId: 'default', writeAccess, permissions: PermissionSet.of(features.map(toFeatureKey)) };
}

const handler = vi.fn(async (_input: unknown, _ctx: unknown) => ({ done: true }));
const base = { title: 'Title', description: 'Does it.', inputSchema: z.object({ id: z.string() }), handler };

beforeEach(() => {
  handler.mockClear();
  registerPlugins(
    [
      {
        name: '@autonnel/plugin-demo',
        version: '1.0.0',
        features: [{ id: 'demo.edit', label: 'Demo', description: 'd' }],
        routes: [{ pattern: '/api/v1.1/demo/[id]/tags', entrypoint: 'x.ts' }],
        agentTools: [
          { ...base, name: 'tag_things', requiredFeature: 'demo.edit', writeAccess: true, rest: { method: 'PUT', path: '/api/v1.1/demo/:id/tags' } },
          { ...base, name: 'internal', requiredFeature: 'demo.edit' },
        ],
      },
    ],
    { checkEngines: false },
  );
});
afterEach(() => resetUiAndPolicyRegistry());

const demo = (names: string[]) => names.filter((n) => n.startsWith('demo_'));

describe('plugin tools over MCP', () => {
  it('offers the tools with a rest address to keys with the permission', async () => {
    expect(demo((await makeMcpServer({ locals: {}, principal: principal(['DEMO_EDIT']) })).permittedToolNames)).toEqual(['demo_tag_things']);
    expect(demo((await makeMcpServer({ locals: {}, principal: principal(['ORDERS']) })).permittedToolNames)).toEqual([]);
  });

  it('runs the handler with the plugin runtime and the key owner', async () => {
    const { callTool } = await makeMcpServer({ locals: { a: 1 }, principal: principal(['DEMO_EDIT']) });
    const out = await callTool('demo_tag_things', { id: 'x' });
    expect(JSON.parse(out.content[0].text)).toEqual({ done: true });
    expect(handler).toHaveBeenCalledWith({ id: 'x' }, { runtime: { name: '@autonnel/plugin-demo', locals: { a: 1 } }, userId: 'u1' });
  });

  it('refuses a write tool for a read-only key and bad arguments', async () => {
    const readOnly = await makeMcpServer({ locals: {}, principal: principal(['DEMO_EDIT'], false) });
    await expect(readOnly.callTool('demo_tag_things', { id: 'x' })).rejects.toThrow(/Write access/);
    const full = await makeMcpServer({ locals: {}, principal: principal(['DEMO_EDIT']) });
    await expect(full.callTool('demo_tag_things', {})).rejects.toThrow(/Invalid arguments/);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('plugin tools in GET /api/v1.1/tools', () => {
  it('lists them with their route, schema and operator note', async () => {
    const url = new URL('http://test/api/v1.1/tools');
    const res = (await listTools({ request: new Request(url, { headers: { authorization: 'Bearer x' } }), locals: {}, params: {}, url } as never)) as Response;
    const { tools } = (await res.json()) as { tools: Array<{ name: string; description: string; inputSchema: { properties: object } }> };
    expect(demo(tools.map((t) => t.name))).toEqual(['demo_tag_things']);
    const tool = tools.find((t) => t.name === 'demo_tag_things')!;
    expect(tool).toMatchObject({ method: 'PUT', path: '/api/v1.1/demo/:id/tags', writeAccess: true, requiredFeature: 'DEMO_EDIT' });
    expect(tool.description).toContain('Ask first.');
    expect(tool.inputSchema.properties).toHaveProperty('id');
    expect(tools.find((t) => t.name === 'get_page')).toMatchObject({ method: 'GET', path: '/api/v1.1/pages/:pageId' });
  });
});
