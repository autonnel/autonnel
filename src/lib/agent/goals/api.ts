import type { Principal } from '@/modules/shared-kernel/principal';
import { mayDeleteGoal } from '../watches/api';
import type { GoalRepository } from './repository';
import type { SuggestionWire } from './suggestions';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const SESSION_ONLY = 'Only a signed-in person can do this.';

export async function handleDeleteGoal(
  input: { id: string; request: Request; principal: Principal },
  deps: { goals: Pick<GoalRepository, 'get' | 'remove'> },
): Promise<Response> {
  if (input.request.headers.has('authorization') || input.principal.kind !== 'user') return json({ error: SESSION_ONLY }, 403);
  const goal = await deps.goals.get(input.id);
  if (!goal) return json({ error: 'Goal not found.' }, 404);
  if (!mayDeleteGoal(goal, input.principal)) {
    return json({ error: "Only the goal's owner or someone with the Settings: Agent permission can delete it." }, 403);
  }
  if (!(await deps.goals.remove(goal.id))) return json({ error: 'Goal not found.' }, 404);
  return json({ deleted: goal.id });
}

export async function handleGetSuggestion(load: () => Promise<SuggestionWire | null>): Promise<Response> {
  return json({ suggestion: await load() });
}

export async function handleDismissSuggestion(dismiss: () => Promise<boolean>): Promise<Response> {
  return json({ dismissed: await dismiss() });
}
