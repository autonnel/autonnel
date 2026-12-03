import { describe, expect, it, vi } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { handleDeleteGoal, handleDismissSuggestion, handleGetSuggestion } from './api';
import type { GoalView } from './repository';

const user = (userId: string, ...features: string[]): Principal => ({
  kind: 'user',
  userId,
  tenantId: 't1',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

const goal: GoalView = {
  id: 'g1',
  ownerId: 'u1',
  conversationId: 'c1',
  text: 'Keep checkout healthy',
  status: 'active',
  reviewDueAt: null,
  reviewReason: null,
  lastReviewAt: null,
  lastReviewNote: null,
  reviewState: 'ok',
  createdAt: '2026-12-01T00:00:00.000Z',
};

function goals() {
  return {
    get: vi.fn(async (id: string) => (id === 'g1' ? goal : null)),
    remove: vi.fn(async (id: string) => id === 'g1'),
  };
}

const del = (headers: Record<string, string> = {}) => new Request('http://x/api/agent/goals/g1', { method: 'DELETE', headers });

describe('handleDeleteGoal', () => {
  it('lets the owner delete the goal with its watches', async () => {
    const repo = goals();
    const res = await handleDeleteGoal({ id: 'g1', request: del(), principal: user('u1', 'AGENT_WATCHES') }, { goals: repo });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 'g1' });
    expect(repo.remove).toHaveBeenCalledWith('g1');
  });

  it('lets someone with Settings: Agent delete another owner\'s goal', async () => {
    const repo = goals();
    const res = await handleDeleteGoal({ id: 'g1', request: del(), principal: user('u2', 'AGENT_WATCHES', 'SETTINGS_AGENT') }, { goals: repo });
    expect(res.status).toBe(200);
    expect(repo.remove).toHaveBeenCalledTimes(1);
  });

  it('refuses a non-owner without Settings: Agent', async () => {
    const repo = goals();
    const res = await handleDeleteGoal({ id: 'g1', request: del(), principal: user('u2', 'AGENT_WATCHES') }, { goals: repo });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/owner/);
    expect(repo.remove).not.toHaveBeenCalled();
  });

  it('refuses a Bearer request and an API key principal, even for the owner', async () => {
    const repo = goals();
    const bearer = await handleDeleteGoal({ id: 'g1', request: del({ authorization: 'Bearer ak_x' }), principal: user('u1', 'AGENT_WATCHES') }, { goals: repo });
    expect(bearer.status).toBe(403);
    const apiKey: Principal = { kind: 'apiClient', apiKeyId: 'k1', userId: 'u1', tenantId: 't1', permissions: PermissionSet.of([]), writeAccess: true };
    expect((await handleDeleteGoal({ id: 'g1', request: del(), principal: apiKey }, { goals: repo })).status).toBe(403);
    expect(repo.remove).not.toHaveBeenCalled();
  });

  it('404s an unknown goal', async () => {
    const res = await handleDeleteGoal({ id: 'nope', request: del(), principal: user('u1', 'AGENT_WATCHES') }, { goals: goals() });
    expect(res.status).toBe(404);
  });
});

describe('suggestion handlers', () => {
  it('returns the viewer suggestion, or null', async () => {
    const wire = { kind: 'uncovered_pages' as const, count: 2, pageNames: ['A', 'B'], promptNames: ['A', 'B'] };
    const res = await handleGetSuggestion(async () => wire);
    expect(await res.json()).toEqual({ suggestion: wire });
    expect(await (await handleGetSuggestion(async () => null)).json()).toEqual({ suggestion: null });
  });

  it('dismisses', async () => {
    expect(await (await handleDismissSuggestion(async () => true)).json()).toEqual({ dismissed: true });
  });
});
