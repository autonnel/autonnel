import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  env: {} as Record<string, string>,
  bindings: {} as Record<string, unknown>,
}));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string, fallback?: unknown) => h.config[key] ?? fallback,
  setConfig: async () => {},
  deleteConfig: async () => {},
}));
vi.mock('@/lib/runtime/env', async (orig) => ({
  ...(await orig<typeof import('@/lib/runtime/env')>()),
  readEnv: (key: string) => h.env[key],
  getBinding: (key: string) => h.bindings[key],
}));

import { resolveRenderBackend } from './render-backend';

beforeEach(() => {
  h.config = {};
  h.env = {};
  h.bindings = {};
});

describe('resolveRenderBackend', () => {
  it('picks the binding, then the stored key, then the env key, else none', async () => {
    expect(await resolveRenderBackend()).toBeNull();

    h.env = { CF_BROWSER_RENDERING_ACCOUNT_ID: 'env-acc', CF_BROWSER_RENDERING_API_TOKEN: 'env-tok' };
    expect(await resolveRenderBackend()).toEqual({ kind: 'api', credentials: { accountId: 'env-acc', apiToken: 'env-tok' } });

    h.config = { 'cf.browser_rendering.account_id': 'stored-acc', 'cf.browser_rendering.api_token': 'stored-tok' };
    expect(await resolveRenderBackend()).toEqual({ kind: 'api', credentials: { accountId: 'stored-acc', apiToken: 'stored-tok' } });

    const binding = { fetch: () => {} };
    h.bindings.BROWSER = binding;
    expect(await resolveRenderBackend()).toEqual({ kind: 'binding', binding });
  });
});
