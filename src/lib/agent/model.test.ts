import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmNotConfiguredError } from '@/lib/llm/errors';

const getAgentModelName = vi.fn();
const resolveLlmModel = vi.fn();
const agentModel = vi.fn();
const toolChecks = vi.fn();

vi.mock('@/lib/config/keys', () => ({ getAgentModelName: () => getAgentModelName(), getAgentToolChecks: () => toolChecks() }));
vi.mock('@/lib/ai/provider', () => ({ resolveLlmModel: (n?: string) => resolveLlmModel(n) }));
vi.mock('@/lib/plugins/registry', () => ({ getPolicyHooks: () => ({ agentModel }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'tenant-1' }));

import { resolveAgentModel, supportsToolCalling } from './model';

const resolved = (modelId: string, protocol: 'anthropic' | 'workers-ai' = 'anthropic') => ({ model: {}, modelId, protocol, signature: `p|${modelId}` });

describe('resolveAgentModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAgentModelName.mockResolvedValue(null);
    agentModel.mockResolvedValue(null);
    toolChecks.mockResolvedValue({});
    resolveLlmModel.mockImplementation(async (n?: string) => resolved(n ?? 'default-id'));
  });

  it('uses the tenant setting first', async () => {
    getAgentModelName.mockResolvedValue('claude');
    agentModel.mockResolvedValue('platform');
    const r = await resolveAgentModel();
    expect(resolveLlmModel).toHaveBeenCalledWith('claude');
    expect(r.source).toBe('tenant');
    expect(r.name).toBe('claude');
  });

  it('falls back to the policy hook', async () => {
    agentModel.mockResolvedValue('platform');
    const r = await resolveAgentModel();
    expect(agentModel).toHaveBeenCalledWith({ id: 'tenant-1' });
    expect(resolveLlmModel).toHaveBeenCalledWith('platform');
    expect(r.source).toBe('platform');
  });

  it('falls back to the default text model', async () => {
    const r = await resolveAgentModel();
    expect(resolveLlmModel).toHaveBeenCalledWith(undefined);
    expect(r.source).toBe('default');
    expect(r.name).toBe('default-id');
  });

  it('a stale tenant setting falls through to the hook', async () => {
    getAgentModelName.mockResolvedValue('gone');
    agentModel.mockResolvedValue('platform');
    resolveLlmModel.mockImplementation(async (n?: string) => {
      if (n === 'gone') throw new LlmNotConfiguredError();
      return resolved(n ?? 'default-id');
    });
    const r = await resolveAgentModel();
    expect(r.source).toBe('platform');
  });

  it('throws when nothing resolves', async () => {
    resolveLlmModel.mockRejectedValue(new LlmNotConfiguredError());
    await expect(resolveAgentModel()).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });
});

describe('supportsToolCalling', () => {
  it('without a check: false for workers-ai only', () => {
    expect(supportsToolCalling({ protocol: 'workers-ai' })).toBe(false);
    expect(supportsToolCalling({ protocol: 'anthropic' })).toBe(true);
    expect(supportsToolCalling({ protocol: 'openai-compatible' })).toBe(true);
  });

  it('a recorded check decides', () => {
    expect(supportsToolCalling({ protocol: 'workers-ai', toolCalling: true })).toBe(true);
    expect(supportsToolCalling({ protocol: 'anthropic', toolCalling: false })).toBe(false);
  });
});

describe('resolveAgentModel tool checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAgentModelName.mockResolvedValue('wai');
    agentModel.mockResolvedValue(null);
    resolveLlmModel.mockImplementation(async (n?: string) => resolved(n ?? 'default-id', 'workers-ai'));
  });

  it('carries the check recorded for this exact model configuration', async () => {
    toolChecks.mockResolvedValue({ 'p|wai': { ok: true, checkedAt: '2026-12-03T00:00:00.000Z' } });
    expect((await resolveAgentModel()).toolCalling).toBe(true);
  });

  it('ignores checks of other configurations', async () => {
    toolChecks.mockResolvedValue({ 'p|other': { ok: true, checkedAt: '2026-12-03T00:00:00.000Z' } });
    const r = await resolveAgentModel();
    expect(r.toolCalling).toBeUndefined();
    expect(supportsToolCalling(r)).toBe(false);
  });
});
