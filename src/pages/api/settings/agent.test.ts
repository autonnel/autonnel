import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  model: null as string | null,
  setName: vi.fn(),
  resolve: vi.fn(),
  usage: vi.fn(),
  platformTokens: vi.fn(),
  budget: vi.fn(),
  backend: null as null | { kind: string },
  checks: {} as Record<string, { ok: boolean; checkedAt: string; reason?: string }>,
  record: vi.fn(),
  probe: vi.fn(),
}));

vi.mock('@/lib/config/keys', () => ({
  getAgentModelName: async () => h.model,
  setAgentModelName: async (n: string | null) => {
    h.setName(n);
    h.model = n;
  },
  getSiteTimezone: async () => 'UTC',
  getAgentToolChecks: async () => h.checks,
  recordAgentToolCheck: h.record,
}));
vi.mock('@/lib/agent/tool-check', () => ({ probeToolCalling: h.probe }));
vi.mock('@/lib/config/llm-models', () => ({
  listLlmModels: async () => [
    { type: 'text', provider: 'anthropic', name: 'claude', modelId: 'c', baseUrl: '', apiKey: 'k', isDefault: true },
    { type: 'text', provider: 'workers-ai', name: 'cf', modelId: 'm', baseUrl: '', apiKey: '' },
    { type: 'image', provider: 'x', name: 'img', modelId: 'i', baseUrl: '', apiKey: 'k' },
  ],
}));
vi.mock('@/lib/agent/model', () => ({
  resolveAgentModel: h.resolve,
  supportsToolCalling: (m: { protocol: string; toolCalling?: boolean }) => m.toolCalling ?? m.protocol !== 'workers-ai',
}));
vi.mock('@/lib/agent/repository', () => ({
  makeAgentRepository: () => ({ usageSummary: h.usage, platformTokensOn: h.platformTokens }),
}));
vi.mock('@/lib/agent/probe/render-backend', () => ({
  resolveRenderBackend: async () => h.backend,
}));
vi.mock('@/lib/agent/budget', () => ({
  getAgentBudget: h.budget,
}));

import { GET, PUT } from './agent';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

function ctx(method: 'GET' | 'PUT', body?: unknown) {
  return {
    request: new Request('http://test/api/settings/agent', {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    params: {},
    locals: {},
  } as never;
}
const call = (features: string[], method: 'GET' | 'PUT', body?: unknown) =>
  runWithContext(
    { tenantId: 'default', principal: { kind: 'user' as const, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) } },
    async () => (method === 'GET' ? GET : PUT)(ctx(method, body)),
  ) as Promise<Response>;

beforeEach(() => {
  h.backend = null;
  h.model = null;
  h.setName.mockReset();
  h.usage.mockReset().mockResolvedValue({ turns: 1, tokensIn: 2, tokensOut: 3 });
  h.resolve.mockReset().mockImplementation(async (o?: { tenant: string | null }) => {
    const name = o && 'tenant' in o ? (o.tenant ?? 'claude') : (h.model ?? 'claude');
    const r =
      name === 'cf'
        ? { name, source: o?.tenant ? 'tenant' : 'default', protocol: 'workers-ai', signature: 'workers-ai||m', model: {} }
        : { name, source: 'default', protocol: 'anthropic', signature: 'anthropic||c', model: {} };
    const check = h.checks[r.signature];
    return check ? { ...r, toolCalling: check.ok } : r;
  });
  h.checks = {};
  h.record.mockReset().mockImplementation(async (sig: string, c: { ok: boolean; checkedAt: string }) => {
    h.checks[sig] = c;
  });
  h.probe.mockReset().mockResolvedValue({ ok: true });
  h.platformTokens.mockReset().mockResolvedValue(420);
  h.budget.mockReset().mockResolvedValue({ dailyTokens: null, watchLimit: 50, minWatchIntervalMinutes: 5 });
});

describe('/api/settings/agent', () => {
  it('requires SETTINGS_AGENT', async () => {
    expect((await call(['SETTINGS_LLM'], 'GET')).status).toBe(403);
    expect((await call(['SETTINGS_LLM'], 'PUT', { model: null })).status).toBe(403);
  });

  it('returns text models, effective model and usage', async () => {
    const body: any = await (await call(['SETTINGS_AGENT'], 'GET')).json();
    expect(body.model).toBeNull();
    expect(body.effective).toEqual({ name: 'claude', source: 'default', protocol: 'anthropic', toolCalling: true });
    expect(body.textModels).toEqual([
      { name: 'claude', provider: 'anthropic', toolCheck: null },
      { name: 'cf', provider: 'workers-ai', toolCheck: null },
    ]);
    expect(body.usage.today).toEqual({ turns: 1, tokensIn: 2, tokensOut: 3 });
    expect(body.usage.month).toEqual({ turns: 1, tokensIn: 2, tokensOut: 3 });
  });

  it('reports the daily allowance only for a platform model with dailyTokens', async () => {
    expect(((await (await call(['SETTINGS_AGENT'], 'GET')).json()) as any).allowance).toBeNull();

    h.budget.mockResolvedValue({ dailyTokens: 1000, watchLimit: 50, minWatchIntervalMinutes: 5 });
    expect(((await (await call(['SETTINGS_AGENT'], 'GET')).json()) as any).allowance).toBeNull();

    h.resolve.mockResolvedValue({ name: 'claude', source: 'platform', protocol: 'anthropic', signature: 'anthropic||c' });
    expect(((await (await call(['SETTINGS_AGENT'], 'GET')).json()) as any).allowance).toEqual({ dailyTokens: 1000, usedToday: 420 });
    expect(h.platformTokens).toHaveBeenCalledWith(new Date().toISOString().slice(0, 10));

    h.budget.mockResolvedValue({ dailyTokens: null, watchLimit: 50, minWatchIntervalMinutes: 5 });
    expect(((await (await call(['SETTINGS_AGENT'], 'GET')).json()) as any).allowance).toBeNull();
  });

  it('reports the active render_page backend without credentials', async () => {
    const get = async () => (await (await call(['SETTINGS_AGENT'], 'GET')).json()) as any;
    expect((await get()).renderBackend).toBeNull();
    h.backend = { kind: 'binding' };
    expect((await get()).renderBackend).toBe('binding');
    h.backend = { kind: 'api', credentials: { accountId: 'acc-1', apiToken: 'tok-secret' } } as never;
    const body = await get();
    expect(body.renderBackend).toBe('api');
    expect(JSON.stringify(body)).not.toContain('tok-secret');
    expect(JSON.stringify(body)).not.toContain('acc-1');
  });

  it('returns effective null when no model resolves', async () => {
    const { LlmNotConfiguredError } = await import('@/lib/llm/errors');
    h.resolve.mockRejectedValue(new LlmNotConfiguredError());
    const res = await call(['SETTINGS_AGENT'], 'GET');
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).effective).toBeNull();
  });

  it('rejects an unknown model name', async () => {
    const res = await call(['SETTINGS_AGENT'], 'PUT', { model: 'nope' });
    expect(res.status).toBe(400);
    expect(h.setName).not.toHaveBeenCalled();
  });

  it('saves a known model and PUT null clears the setting', async () => {
    expect((await call(['SETTINGS_AGENT'], 'PUT', { model: 'claude' })).status).toBe(200);
    expect(h.setName).toHaveBeenLastCalledWith('claude');
    const res = await call(['SETTINGS_AGENT'], 'PUT', { model: null });
    expect(res.status).toBe(200);
    expect(h.setName).toHaveBeenLastCalledWith(null);
  });

  it('tests the chosen model with a tool call before saving and records the result', async () => {
    const res = await call(['SETTINGS_AGENT'], 'PUT', { model: 'cf' });
    expect(res.status).toBe(200);
    expect(h.resolve).toHaveBeenCalledWith({ tenant: 'cf' });
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.setName).toHaveBeenLastCalledWith('cf');
    const body: any = await res.json();
    expect(body.effective).toMatchObject({ name: 'cf', protocol: 'workers-ai', toolCalling: true });
    expect(body.textModels.find((m: any) => m.name === 'cf').toolCheck).toBe('passed');
  });

  it('refuses to save a model that does not call the tool', async () => {
    h.probe.mockResolvedValue({ ok: false, reason: 'The model did not call the tool as asked.' });
    const res = await call(['SETTINGS_AGENT'], 'PUT', { model: 'cf' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain('cf failed the tool check: The model did not call the tool as asked.');
    expect(h.setName).not.toHaveBeenCalled();
    expect(h.checks['workers-ai||m']).toMatchObject({ ok: false });
    const body: any = await (await call(['SETTINGS_AGENT'], 'GET')).json();
    expect(body.textModels.find((m: any) => m.name === 'cf').toolCheck).toBe('failed');
  });

  it('clearing the setting tests the model that would take over', async () => {
    h.probe.mockResolvedValue({ ok: false, reason: 'nope' });
    const res = await call(['SETTINGS_AGENT'], 'PUT', { model: null });
    expect(h.resolve).toHaveBeenCalledWith({ tenant: null });
    expect(res.status).toBe(400);
    expect(h.setName).not.toHaveBeenCalled();
  });
});
