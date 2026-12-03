import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIRoute } from 'astro';

// Review Focus 1: a secret setting changed through the Settings routes, from the route through
// setConfig and the real recordAudit down to the stored row (only the stores are faked).
const h = vi.hoisted(() => ({
  rows: [] as any[],
  store: new Map<string, { value: unknown; isSecret: boolean }>(),
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    auditLog: {
      create: async ({ data }: any) => {
        h.rows.push(data);
      },
      findFirst: async () => null,
      update: async () => undefined,
    },
  }),
  getRequestDb: () => undefined,
  runWithRequestDb: (fn: () => unknown) => fn(),
  disposeRequestDb: async () => {},
}));
vi.mock('@/composition/make-platform', () => ({
  makePlatform: () => ({
    getEffectiveConfig: { get: async (key: string) => h.store.get(key)?.value },
    setConfig: {
      set: async (key: string, value: unknown) => {
        if (value === null) h.store.delete(key);
        else h.store.set(key, { value, isSecret: false });
      },
    },
    readConfigEntry: async (key: string) => h.store.get(key) ?? null,
  }),
}));

import { PUT as putBrowserRendering } from './browser-rendering';
import { POST as postLlm } from './llm';
import { flushAuditForTests } from '@/lib/audit/record';
import { beginRequestAudit, runWithContext, semanticAuditWritten } from '@/lib/tenant/context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const principal = {
  kind: 'user' as const,
  userId: 'u1',
  tenantId: 't1',
  permissions: PermissionSet.of(['SETTINGS_BROWSER_RENDERING', 'SETTINGS_LLM'].map(toFeatureKey)),
};

async function inSession(route: APIRoute, path: string, method: string, body: unknown) {
  return runWithContext({ tenantId: 't1', principal }, async () => {
    beginRequestAudit({ actor: { kind: 'session', userId: 'u1', requestPath: path } });
    const res = await route({
      request: new Request(`http://admin.test${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      params: {},
      locals: {},
    } as never) as Response;
    return { status: res.status, semantic: semanticAuditWritten() };
  });
}

beforeEach(() => {
  h.rows.length = 0;
  h.store.clear();
});

describe('secret settings in the audit log', () => {
  it('Browser Rendering token: one config.changed row, the key redacted, the value nowhere', async () => {
    h.store.set('cf.browser_rendering.api_token', { value: 'old-token-aaaa', isSecret: false });
    const { status, semantic } = await inSession(putBrowserRendering, '/api/settings/browser-rendering', 'PUT', {
      accountId: 'acc-1',
      apiToken: 'new-token-bbbb',
    });
    await flushAuditForTests();
    expect(status).toBe(200);
    expect(semantic).toBe(true);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({
      tenantId: 't1',
      actorKind: 'session',
      actorUserId: 'u1',
      action: 'config.changed',
      entityType: 'config',
      requestPath: '/api/settings/browser-rendering',
      changes: [
        { field: 'cf.browser_rendering.account_id', before: null, after: 'acc-1' },
        { field: 'cf.browser_rendering.api_token', before: '[redacted]', after: '[redacted]' },
      ],
    });
    expect(JSON.stringify(h.rows)).not.toMatch(/token-aaaa|token-bbbb/);
  });

  it('LLM API key: the model is diffed per field with the key redacted', async () => {
    await inSession(postLlm, '/api/settings/llm', 'POST', {
      type: 'text',
      name: 'claude',
      provider: 'anthropic',
      modelId: 'claude-x',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-secret-1234',
    });
    await flushAuditForTests();
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].changes).toContainEqual({ field: 'llm.models.claude.apiKey', before: '[redacted]', after: '[redacted]' });
    expect(h.rows[0].changes).toContainEqual({ field: 'llm.models.claude.modelId', before: null, after: 'claude-x' });
    expect(JSON.stringify(h.rows)).not.toContain('sk-ant-secret-1234');
  });
});
