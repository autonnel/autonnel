import { describe, it, expect, vi, beforeEach } from 'vitest';
import { knownAgentToolNames } from '@/lib/agent/tool-names';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));

const h = vi.hoisted(() => ({ stored: undefined as unknown, setConfig: vi.fn() }));

vi.mock('@/lib/config/get-config', async () => {
  const actual = await vi.importActual<typeof import('@/lib/config/get-config')>('@/lib/config/get-config');
  return {
    ...actual,
    getConfig: async () => h.stored,
    readStoredConfig: async () => h.stored ?? null,
    setConfig: async (key: string, value: unknown) => {
      h.setConfig(key, value);
      h.stored = value;
    },
  };
});

import { GET, PUT } from './agent-access';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

function principal(features: string[]) {
  return { kind: 'user' as const, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) };
}

function ctx(method: 'GET' | 'PUT', body?: unknown) {
  return {
    request: new Request('http://test/api/settings/agent-access', {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    params: {},
    locals: {},
  } as never;
}

const ADMIN = ['API_KEYS', 'SETTINGS_USERS'];
const call = (features: string[], method: 'GET' | 'PUT', body?: unknown) =>
  runWithContext({ tenantId: 'default', principal: principal(features) }, async () =>
    (method === 'GET' ? GET : PUT)(ctx(method, body)),
  ) as Promise<Response>;

const valid = { mcpEnabled: true, restEnabled: false, instructions: 'Always pass funnelId', toolNotes: { create_page: 'Use a funnel' } };

beforeEach(() => {
  h.stored = undefined;
  h.setConfig.mockReset();
});

describe('/api/settings/agent-access', () => {
  it('rejects a user with API_KEYS only', async () => {
    expect((await call(['API_KEYS'], 'GET')).status).toBe(403);
    expect((await call(['API_KEYS'], 'PUT', valid)).status).toBe(403);
    expect(h.setConfig).not.toHaveBeenCalled();
  });

  it('returns defaults and the grouped tool list', async () => {
    const res = await call(ADMIN, 'GET');
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body).toMatchObject({ mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} });
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(knownAgentToolNames());
    expect(body.tools.find((t: { name: string }) => t.name === 'create_page')).toMatchObject({ group: 'Pages', title: 'Create page' });
  });

  it('rejects turning both channels off', async () => {
    const res = await call(ADMIN, 'PUT', { ...valid, restEnabled: false, mcpEnabled: false });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/at least one/i);
    expect(h.setConfig).not.toHaveBeenCalled();
  });

  it('stores a valid config under agent.access and returns it', async () => {
    const res = await call(ADMIN, 'PUT', { ...valid, toolNotes: { ...valid.toolNotes, gone_tool: 'x' } });
    expect(res.status).toBe(200);
    expect(h.setConfig).toHaveBeenCalledWith('agent.access', valid);
    const body: any = await res.json();
    expect(body).toMatchObject(valid);
  });
});
