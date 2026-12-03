import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';

// A write tool reached over the real MCP transport (SSE answers before the tool runs) or the REST
// bridge, through the middleware, down to the stored audit rows. Only the database is faked.
const h = vi.hoisted(() => ({ rows: [] as any[] }));

const fakeDb: any = {
  $extends: () => fakeDb,
  auditLog: {
    create: async ({ data }: any) => {
      h.rows.push(data);
    },
    findFirst: async () => null,
    update: async () => undefined,
  },
};
vi.mock('@/lib/db', async (orig) => ({
  ...(await orig<typeof import('@/lib/db')>()),
  getBasePrisma: () => fakeDb,
  getRequestDb: () => undefined,
}));
vi.mock('@/composition/make-identity', async () => {
  const { PermissionSet } = await import('@/modules/shared-kernel/permission-set');
  const { toFeatureKey } = await import('@/modules/identity/domain/feature-key');
  const { runWithContext } = await import('@/lib/tenant/context');
  const principal = { kind: 'apiClient', apiKeyId: 'k1', userId: 'u1', tenantId: 'default', writeAccess: true, permissions: PermissionSet.of([toFeatureKey('ORDERS')]) };
  const authenticate = async (header: string | null) => (header?.startsWith('Bearer ') ? principal : null);
  return {
    makeIdentity: () => ({
      apiAuth: { authenticate },
      tenantContext: {
        establish: async (request: Request, fn: () => Promise<Response>) =>
          runWithContext({ tenantId: 'default', principal: (await authenticate(request.headers.get('authorization'))) as any }, fn),
      },
    }),
  };
});
vi.mock('@/lib/agent-access/config', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent-access/config')>()),
  getAgentAccess: async () => ({ mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} }),
}));
vi.mock('@/composition/mcp/tools', () => {
  const tools = [
    {
      name: 'deliver_order',
      title: 'Deliver',
      description: 'Mark an order as delivered.',
      requiredFeature: 'ORDERS',
      writeAccess: true,
      inputSchema: z.object({ orderId: z.string().min(1) }),
      handler: async () => {
        // Real handlers do I/O, so the SSE response is already returned when they finish.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { state: 'DELIVERED' };
      },
    },
    {
      name: 'set_order_tags',
      title: 'Tags',
      description: 'Replace the tags of an order.',
      requiredFeature: 'ORDERS',
      writeAccess: true,
      inputSchema: z.object({ orderId: z.string().min(1) }),
      handler: async (input: { orderId: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const { recordAudit } = await import('@/lib/audit/record');
        recordAudit({ action: 'plugin.test.order_tags_changed', entityType: 'order', entityId: input.orderId, summary: 'Changed tags' });
        return { ok: true };
      },
    },
    {
      name: 'list_orders',
      title: 'List',
      description: 'List orders.',
      requiredFeature: 'ORDERS',
      writeAccess: false,
      inputSchema: z.object({}),
      handler: async () => ({ orders: [] }),
    },
  ];
  return { allToolDefinitions: () => tools, toolGroups: () => [{ label: 'Orders', tools }] };
});

import { onRequest } from '@/middleware';
import { POST as mcpPost } from '@/pages/api/mcp';
import { toolRoute } from './rest-bridge';
import { flushAuditForTests } from '@/lib/audit/record';

const prevAdminDomain = process.env.ADMIN_DOMAIN;
beforeEach(() => {
  h.rows.length = 0;
  process.env.ADMIN_DOMAIN = 'admin.test';
});
afterEach(() => {
  if (prevAdminDomain === undefined) delete process.env.ADMIN_DOMAIN;
  else process.env.ADMIN_DOMAIN = prevAdminDomain;
});

function apiContext(path: string, body: unknown, params: Record<string, string> = {}) {
  const url = `https://admin.test${path}`;
  const request = new Request(url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer key',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
  });
  // Request drops a host header given to its constructor; the middleware needs it to see the admin host.
  const headers = new Headers(request.headers);
  headers.set('host', 'admin.test');
  Object.defineProperty(request, 'headers', { value: headers });
  return { request, url: new URL(url), locals: {}, params, cookies: { has: () => false, get: () => undefined } } as any;
}

async function throughMiddleware(context: any, route: (ctx: any) => Promise<Response> | Response) {
  const response = await onRequest(context, (async () => route(context)) as any);
  const text = await response.text();
  await flushAuditForTests();
  return { response, text };
}

const rpc = (id: number, name: string, args: unknown) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

describe('tool call fallback over the MCP transport', () => {
  it('a write tool that records nothing: one request entry naming the tool, mcp actor', async () => {
    const { response, text } = await throughMiddleware(apiContext('/api/mcp', rpc(1, 'deliver_order', { orderId: 'o1' })), mcpPost);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(text).toContain('DELIVERED');
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({
      action: 'request',
      entityType: 'request',
      summary: 'MCP tool deliver_order',
      actorKind: 'mcp',
      apiKeyId: 'k1',
      actorUserId: 'u1',
      requestPath: '/api/mcp',
    });
  });

  it('a write tool with its own semantic entry: no extra request entry', async () => {
    const { text } = await throughMiddleware(apiContext('/api/mcp', rpc(1, 'set_order_tags', { orderId: 'o1' })), mcpPost);
    expect(text).toContain('ok');
    expect(h.rows.map((r) => r.action)).toEqual(['plugin.test.order_tags_changed']);
    expect(h.rows[0]).toMatchObject({ actorKind: 'mcp', apiKeyId: 'k1' });
  });

  it('a read tool or a failed write tool: nothing', async () => {
    await throughMiddleware(apiContext('/api/mcp', rpc(1, 'list_orders', {})), mcpPost);
    await throughMiddleware(apiContext('/api/mcp', rpc(2, 'deliver_order', { orderId: '' })), mcpPost);
    expect(h.rows).toEqual([]);
  });

  it('a JSON-RPC batch: one entry per write call', async () => {
    await throughMiddleware(
      apiContext('/api/mcp', [rpc(1, 'deliver_order', { orderId: 'o1' }), rpc(2, 'set_order_tags', { orderId: 'o2' }), rpc(3, 'deliver_order', { orderId: 'o3' })]),
      mcpPost,
    );
    expect(h.rows.map((r) => r.summary ?? r.action).sort()).toEqual(['Changed tags', 'MCP tool deliver_order', 'MCP tool deliver_order']);
  });
});

describe('tool call fallback over REST', () => {
  it('a write tool that records nothing: exactly one entry, naming the tool, rest actor', async () => {
    const route = toolRoute('deliver_order');
    const { response } = await throughMiddleware(apiContext('/api/v1.1/orders/o1/deliver', {}, { orderId: 'o1' }), route as any);
    expect(response.status).toBe(200);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ action: 'request', summary: 'REST tool deliver_order', actorKind: 'rest', apiKeyId: 'k1' });
  });

  it('a write tool with its own semantic entry: only that entry', async () => {
    const route = toolRoute('set_order_tags');
    await throughMiddleware(apiContext('/api/v1.1/orders/o1/tags', {}, { orderId: 'o1' }), route as any);
    expect(h.rows.map((r) => r.action)).toEqual(['plugin.test.order_tags_changed']);
  });
});
