import type { Principal } from '@/modules/shared-kernel/principal';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { allToolDefinitions } from '@/composition/mcp/tools';
import { pluginToolName, featureGrantKey } from '@/lib/plugins/agent-tool-name';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { featureForAction, triggerActionsForPattern } from '@/lib/audit/actions';
import { activePluginAgentTools } from '../tool-names';
import type { WatchSpec } from './spec';
import type { WatchRunView, WatchView } from './types';
import { stripNotified, stripUrls } from './redact';

export const RUN_FAILED = 'The run failed.';

function requiredFeatures(): Map<string, string> {
  const map = new Map<string, string>();
  for (const d of allToolDefinitions()) map.set(d.name, d.requiredFeature);
  for (const { pluginName, tool } of activePluginAgentTools()) map.set(pluginToolName(pluginName, tool.name), tool.requiredFeature);
  return map;
}

// Run data comes from the owner's tools and, for event watches, the audit entries the trigger read;
// another viewer sees it only if they could read it themselves.
export function canReadWatchData(spec: Pick<WatchSpec, 'observe' | 'trigger' | 'forEach'>, principal: Principal, visible: VisibleFunnels): boolean {
  if (!visible.all) return false;
  const actions = spec.trigger?.events.actions.flatMap(triggerActionsForPattern) ?? [];
  const mayReadEvents = actions.every((a) => {
    const feature = featureForAction(a);
    return !!feature && principal.permissions.has(feature);
  });
  if (!mayReadEvents) return false;
  const required = requiredFeatures();
  const tools = [...(spec.forEach ? [spec.forEach.tool] : []), ...spec.observe.map((s) => s.tool)];
  return tools.every((tool) => {
    const feature = required.get(tool);
    return feature !== undefined && principal.permissions.has(toFeatureKey(featureGrantKey(feature)));
  });
}

// A goal's review note is model output written with the owner's access: others see it only when they can read every goal watch.
export function mayReadGoalNote(
  goal: { id: string; ownerId: string },
  watches: Array<Pick<WatchView, 'goalId' | 'spec'>>,
  viewer: Principal,
  visible: VisibleFunnels,
): boolean {
  if (goal.ownerId === viewer.userId) return true;
  if (!visible.all) return false;
  return watches.filter((w) => w.goalId === goal.id).every((w) => canReadWatchData(w.spec, viewer, visible));
}

type RunFields = Pick<WatchRunView, 'outcome' | 'values' | 'error' | 'notified'>;

export function presentRun<T extends RunFields>(run: T, mayRead: boolean): T {
  if (mayRead) {
    return { ...run, error: run.error ? stripUrls(run.error) : null, notified: run.notified ? stripNotified(run.notified) : null };
  }
  return {
    ...run,
    values: null,
    error: run.outcome === 'error' ? RUN_FAILED : run.error ? stripUrls(run.error) : null,
    notified: run.notified?.map(({ error: _error, ...n }) => n) ?? null,
  };
}
