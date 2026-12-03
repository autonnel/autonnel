import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_POLICY_HOOKS } from '@/lib/hooks/policy/defaults';
import type { PolicyHooks } from '@/lib/plugins/types';

let hooks: Required<PolicyHooks> = { ...DEFAULT_POLICY_HOOKS };
const logged: Array<[string, Record<string, unknown> | undefined]> = [];

vi.mock('@/lib/plugins/registry', () => ({ getPolicyHooks: () => hooks }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: (m: string, meta?: Record<string, unknown>) => logged.push([m, meta]) }),
}));

import { resolveVisibleFunnels } from './visible-funnels';

beforeEach(() => {
  hooks = { ...DEFAULT_POLICY_HOOKS };
  logged.length = 0;
});

describe('resolveVisibleFunnels', () => {
  it('defaults to all', async () => {
    expect(await resolveVisibleFunnels({ id: 'u1' })).toEqual({ all: true });
  });

  it('returns the plugin hook result with tenant context and user', async () => {
    const visibleFunnels = vi.fn(async () => ({ all: false as const, funnelIds: ['f1'] }));
    hooks = { ...hooks, visibleFunnels };
    expect(await resolveVisibleFunnels({ id: 'u1' })).toEqual({ all: false, funnelIds: ['f1'] });
    expect(visibleFunnels).toHaveBeenCalledWith({ id: 't1' }, { id: 'u1' });
  });

  it('a throwing hook fails closed and logs', async () => {
    hooks = { ...hooks, visibleFunnels: () => { throw new Error('boom'); } };
    expect(await resolveVisibleFunnels({ id: 'u1' })).toEqual({ all: false, funnelIds: [] });
    expect(logged).toHaveLength(1);
  });
});
