import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';

const h = vi.hoisted(() => ({
  denial: vi.fn(),
  remove: vi.fn(async () => true),
  suggestionFor: vi.fn(async () => null),
  dismissSuggestion: vi.fn(async () => true),
}));
vi.mock('@/lib/api/feature-denial', () => ({ featureDenial: h.denial }));
vi.mock('@/modules/identity/published/principal', () => ({
  getPrincipal: () => ({ kind: 'user', userId: 'u1', tenantId: 't1', permissions: PermissionSet.of([toFeatureKey('AGENT_WATCHES')]) }),
}));
vi.mock('@/lib/agent/goals/repository', () => ({
  makeGoalRepository: () => ({ get: async (id: string) => (id === 'g1' ? { id: 'g1', ownerId: 'u1' } : null), remove: h.remove }),
}));
vi.mock('@/composition/agent-suggestions-deps', () => ({
  makeSuggestionViewerDeps: () => ({}),
  currentViewer: async () => ({ userId: 'u1', visible: { all: true } }),
}));
vi.mock('@/lib/agent/goals/suggestions', () => ({ suggestionFor: h.suggestionFor, dismissSuggestion: h.dismissSuggestion }));

import * as goal from './[id]';
import * as suggestions from '../suggestions';
import * as dismiss from '../suggestions/dismiss';

const ctx = (method: string, headers: Record<string, string> = {}): any => ({
  params: { id: 'g1' },
  request: new Request('http://x/', { method, headers }),
  url: new URL('http://x/'),
});

describe('goal and suggestion routes', () => {
  beforeEach(() => {
    h.denial.mockReset();
    h.remove.mockClear();
  });

  it('check their features', async () => {
    h.denial.mockReturnValue(new Response('{"error":"Forbidden"}', { status: 403 }));
    for (const [handler, method, features] of [
      [goal.DELETE, 'DELETE', ['AGENT_WATCHES']],
      [suggestions.GET, 'GET', ['AGENT_WATCHES', 'PAGES']],
      [dismiss.POST, 'POST', ['AGENT_WATCHES', 'PAGES']],
    ] as const) {
      h.denial.mockClear();
      expect((await handler(ctx(method))).status).toBe(403);
      expect(h.denial).toHaveBeenCalledWith(...features);
    }
  });

  it('DELETE goal is session only', async () => {
    h.denial.mockReturnValue(null);
    expect((await goal.DELETE(ctx('DELETE', { authorization: 'Bearer ak_1' }))).status).toBe(403);
    expect(h.remove).not.toHaveBeenCalled();
    const res = await goal.DELETE(ctx('DELETE'));
    expect(res.status).toBe(200);
    expect(h.remove).toHaveBeenCalledWith('g1');
  });

  it('suggestion routes answer for the signed-in viewer', async () => {
    h.denial.mockReturnValue(null);
    expect(await (await suggestions.GET(ctx('GET'))).json()).toEqual({ suggestion: null });
    expect(await (await dismiss.POST(ctx('POST'))).json()).toEqual({ dismissed: true });
    expect(h.dismissSuggestion).toHaveBeenCalledWith({ userId: 'u1', visible: { all: true } }, {});
  });
});
