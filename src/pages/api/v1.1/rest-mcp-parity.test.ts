import { describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
vi.mock("@/lib/agent-access/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/agent-access/config")>()),
  getAgentAccess: async () => ({ mcpEnabled: true, restEnabled: true, instructions: "", toolNotes: {} }),
}));


vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({
    apiAuth: {
      authenticate: async () => {
        const { PermissionSet } = await import('@/modules/identity/domain/permission-set');
        const { toFeatureKey } = await import('@/modules/identity/domain/feature-key');
        return {
          kind: 'apiClient',
          apiKeyId: 'k1',
          tenantId: 'default',
          writeAccess: true,
          permissions: PermissionSet.of(['PAGES', 'FUNNELS', 'ORDERS', 'ANALYTICS'].map(toFeatureKey)),
        };
      },
    },
  }),
}));
vi.mock('@/composition/mcp/tools', () => {
  const echo = (name: string, feature: string, writeAccess: boolean, inputSchema: z.ZodType) => ({
    name,
    title: name,
    description: name,
    requiredFeature: feature,
    writeAccess,
    inputSchema,
    handler: async (input: unknown) => ({ tool: name, input }),
  });
  const paging = { page: z.number().int().optional(), limit: z.number().int().optional() };
  return {
    allToolDefinitions: () => [
      echo('list_funnels', 'FUNNELS', false, z.object(paging)),
      echo('get_funnel', 'FUNNELS', false, z.object({ funnelId: z.string() })),
      echo('list_pages', 'PAGES', false, z.object({ ...paging, search: z.string().optional() })),
      echo('get_page', 'PAGES', false, z.object({ pageId: z.string() })),
      echo('list_products', 'PAGES', false, z.object({ search: z.string().optional(), limit: z.number().optional() })),
      echo('deliver_order', 'ORDERS', true, z.object({ orderId: z.string() })),
      echo('set_order_tags', 'ORDERS', true, z.object({ orderId: z.string(), tags: z.array(z.string()) })),
      echo('get_stats', 'ANALYTICS', false, z.object({ funnelId: z.string().optional(), timezone: z.string().optional() })),
      ...['sync_orders', 'sync_ad_spend', 'sync_ad_objects'].map((n) =>
        echo(n, n === 'sync_orders' ? 'ORDERS' : 'ANALYTICS', false, z.object({ cursor: z.string().optional(), limit: z.number().int().optional() })),
      ),
      echo('sync_tag_values', 'ANALYTICS', false, z.object({ key: z.string(), cursor: z.string().optional(), limit: z.number().int().optional() })),
      ...['create_funnel', 'update_funnel', 'delete_funnel', 'create_page', 'update_page'].map((n) =>
        echo(n, n.includes('page') ? 'PAGES' : 'FUNNELS', true, z.object({}).passthrough()),
      ),
    ],
  };
});

import { GET as FunnelsGet } from './funnels/index';
import { GET as FunnelGet } from './funnels/[funnelId]';
import { GET as PagesGet } from './pages/index';
import { GET as PageGet } from './pages/[pageId]';
import { GET as ProductsGet } from './products/index';
import { POST as DeliverPost } from './orders/[orderId]/deliver';
import { PUT as OrderTagsPut } from './orders/[orderId]/tags';
import { GET as StatsGet } from './analytics/index';
import { GET as SyncOrdersGet } from './sync/orders';
import { GET as SyncAdSpendGet } from './sync/ad-spend';
import { GET as SyncAdObjectsGet } from './sync/ad-objects';
import { GET as SyncTagValuesGet } from './sync/tag-values';

function ctx(method: string, path: string, params: Record<string, string> = {}) {
  const url = new URL(`http://test${path}`);
  return {
    request: new Request(url, { method, headers: { authorization: 'Bearer sk_test' } }),
    locals: {},
    params,
    url,
  } as never;
}

function bodyCtx(method: string, path: string, params: Record<string, string>, body: unknown) {
  const url = new URL(`http://test${path}`);
  return {
    request: new Request(url, {
      method,
      headers: { authorization: 'Bearer sk_test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    locals: {},
    params,
    url,
  } as never;
}

async function call(route: unknown, c: unknown) {
  const res = (await (route as (c: unknown) => Promise<Response>)(c)) as Response;
  return { status: res.status, body: await res.json() };
}

describe('REST routes run the MCP tool of the same name', () => {
  it.each([
    ['list_funnels', FunnelsGet, ctx('GET', '/api/v1.1/funnels?page=2&limit=5'), { page: 2, limit: 5 }],
    ['get_funnel', FunnelGet, ctx('GET', '/api/v1.1/funnels/f1', { funnelId: 'f1' }), { funnelId: 'f1' }],
    ['list_pages', PagesGet, ctx('GET', '/api/v1.1/pages?search=sale&limit=3'), { search: 'sale', limit: 3 }],
    ['get_page', PageGet, ctx('GET', '/api/v1.1/pages/p1', { pageId: 'p1' }), { pageId: 'p1' }],
    ['list_products', ProductsGet, ctx('GET', '/api/v1.1/products?search=shirt&limit=10'), { search: 'shirt', limit: 10 }],
    ['deliver_order', DeliverPost, ctx('POST', '/api/v1.1/orders/o1/deliver', { orderId: 'o1' }), { orderId: 'o1' }],
    ['set_order_tags', OrderTagsPut, bodyCtx('PUT', '/api/v1.1/orders/o1/tags', { orderId: 'o1' }, { tags: ['a'] }), { orderId: 'o1', tags: ['a'] }],
    ['get_stats', StatsGet, ctx('GET', '/api/v1.1/analytics?funnelId=f1&timezone=UTC'), { funnelId: 'f1', timezone: 'UTC' }],
    ['sync_orders', SyncOrdersGet, ctx('GET', '/api/v1.1/sync/orders?cursor=abc&limit=500'), { cursor: 'abc', limit: 500 }],
    ['sync_ad_spend', SyncAdSpendGet, ctx('GET', '/api/v1.1/sync/ad-spend?limit=1'), { limit: 1 }],
    ['sync_ad_objects', SyncAdObjectsGet, ctx('GET', '/api/v1.1/sync/ad-objects'), {}],
    ['sync_tag_values', SyncTagValuesGet, ctx('GET', '/api/v1.1/sync/tag-values?key=project&limit=5'), { key: 'project', limit: 5 }],
  ])('%s', async (tool, route, c, input) => {
    const { status, body } = await call(route, c);
    expect(status).toBe(200);
    expect(body).toEqual({ tool, input });
  });
});

describe('every MCP tool is reachable over REST', () => {
  function scanToolRoutes(): Record<string, { method: string; path: string }> {
    const found: Record<string, { method: string; path: string }> = {};
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (name.endsWith('.ts') && !name.includes('.test.')) {
          const rel = relative(__dirname, file).replace(/\.ts$/, '').replace(/(^|\/)index$/, '');
          const path = `/api/v1.1/${rel}`.replace(/\/$/, '').replace(/\[\.\.\.([^\]]+)\]/g, ':$1*').replace(/\[([^\]]+)\]/g, ':$1');
          for (const m of readFileSync(file, 'utf8').matchAll(/export const ([A-Z]+) = toolRoute\('([a-z_]+)'/g)) {
            found[m[2]] = { method: m[1], path };
          }
        }
      }
    };
    walk(__dirname);
    return found;
  }

  it('REST_ROUTES lists exactly the tool routes, and covers every tool', async () => {
    const { allToolDefinitions } = await vi.importActual<typeof import('@/composition/mcp/tools')>(
      '@/composition/mcp/tools',
    );
    const { REST_ROUTES } = await import('@/composition/mcp/rest-routes');
    expect(scanToolRoutes()).toEqual(REST_ROUTES);
    expect(Object.keys(REST_ROUTES).sort()).toEqual(allToolDefinitions().map((t) => t.name).sort());
  });
});
