import { featureGrantKey } from '@/lib/plugins/agent-tool-name';
import { listPluginAuditActions } from '@/lib/plugins/registry';
import { toFeatureKey, type FeatureKey } from '@/modules/shared-kernel/feature-key';

// Every action the core writes. Recorders take `CoreAuditAction`, so a new name must be added here.
export const CORE_AUDIT_ACTIONS = [
  'page.created',
  'page.updated',
  'page.content_saved',
  'page.published',
  'page.unpublished',
  'page.slug_changed',
  'page.links_changed',
  'page.domains_changed',
  'page.deleted',
  'page.locked',
  'page.unlocked',
  'template.created',
  'template.deleted',
  'funnel.created',
  'funnel.updated',
  'funnel.duplicated',
  'funnel.deleted',
  'funnel.step_added',
  'funnel.step_removed',
  'funnel.step_replaced',
  'funnel.step_slug_changed',
  'experiment.created',
  'experiment.updated',
  'experiment.started',
  'experiment.concluded',
  'experiment.deleted',
  'experiment.arm_added',
  'experiment.arm_updated',
  'experiment.arm_removed',
  'domain.added',
  'domain.removed',
  'domain.primary_changed',
  'domain.settings_changed',
  'domain.file_put',
  'domain.file_deleted',
  'config.changed',
  'user.registered',
  'user.admin_provisioned',
  'user.password_changed',
  'user.password_reset',
  'user.roles_changed',
  'user.code_changed',
  'user.totp_bound',
  'user.totp_reset',
  'membership.suspended',
  'invitation.created',
  'invitation.revoked',
  'invitation.accepted',
  'role.created',
  'role.updated',
  'role.deleted',
  'role.grants_changed',
  'order.tags_changed',
  'ad_account.tags_changed',
  'plugin_object.tags_changed',
  'tag_key.created',
  'tag_key.updated',
  'tag_key.deleted',
  'tag_value.created',
  'tag_value.renamed',
  'tag_value.merged',
  'tag_value.moved',
  'tag_value.deleted',
  'api_key.created',
  'api_key.deleted',
  'api_key.write_access_changed',
  'api_key.owner_assigned',
  'payment_account.created',
  'payment_account.updated',
  'payment_account.deleted',
  'payment_account.bound',
  'payment_account.unbound',
  'agent.settings_changed',
  'agent.access_changed',
  'agent.probe_key_rotated',
  'watch.created',
  'watch.updated',
  'watch.paused',
  'watch.resumed',
  'watch.deleted',
  'goal.created',
  'goal.deleted',
  'goal.reviewed',
  'goal.paused',
  'goal.resumed',
  'request',
] as const;

export type CoreAuditAction = (typeof CORE_AUDIT_ACTIONS)[number];
export type AuditAction = CoreAuditAction | `plugin.${string}`;

import { isCoalescingAction } from './coalescing';
export { COALESCING_AUDIT_ACTIONS, isCoalescingAction, type CoalescingAuditAction } from './coalescing';

// Group -> the feature that guards the entity, needed to subscribe a watch to the group's events.
export const AUDIT_ACTION_GROUPS = {
  page: 'PAGES',
  template: 'PAGES',
  funnel: 'FUNNELS',
  experiment: 'FUNNELS',
  domain: 'SETTINGS_DOMAINS',
  config: 'SETTINGS_AUDIT',
  user: 'SETTINGS_USERS',
  membership: 'SETTINGS_USERS',
  role: 'SETTINGS_USERS',
  invitation: 'SETTINGS_USERS',
  api_key: 'API_KEYS',
  order: 'ORDERS',
  ad_account: 'MARKETING',
  plugin_object: 'SETTINGS_TAGS',
  tag_key: 'SETTINGS_TAGS',
  tag_value: 'SETTINGS_TAGS',
  payment_account: 'SETTINGS_PAYMENT',
  agent: 'SETTINGS_AGENT',
  watch: 'AGENT_WATCHES',
  goal: 'AGENT_WATCHES',
} as const;

const REQUEST_FEATURE = 'SETTINGS_AUDIT';
const CORE = new Set<string>(CORE_AUDIT_ACTIONS);

const pluginAction = (action: string) => listPluginAuditActions().find((a) => a.action === action);

export function knownActions(): string[] {
  return [...CORE_AUDIT_ACTIONS, ...listPluginAuditActions().map((a) => a.action)];
}

export function isKnownAction(action: string): boolean {
  return CORE.has(action) || !!pluginAction(action);
}

export function featureForAction(action: string): FeatureKey | null {
  if (action === 'request') return toFeatureKey(REQUEST_FEATURE);
  if (CORE.has(action)) {
    const group = action.split('.')[0] as keyof typeof AUDIT_ACTION_GROUPS;
    return toFeatureKey(AUDIT_ACTION_GROUPS[group]);
  }
  const plugin = pluginAction(action);
  return plugin ? toFeatureKey(featureGrantKey(plugin.feature)) : null;
}

const wildcardPrefix = (pattern: string) => (pattern.endsWith('.*') ? pattern.slice(0, -1) : null);

export function actionMatches(pattern: string, action: string): boolean {
  const prefix = wildcardPrefix(pattern);
  return prefix ? action.startsWith(prefix) && action.length > prefix.length : action === pattern;
}

// Known actions a trigger pattern (exact name or `prefix.*`) covers; empty when it covers none.
export function actionsForPattern(pattern: string): string[] {
  if (!wildcardPrefix(pattern)) return isKnownAction(pattern) ? [pattern] : [];
  return knownActions().filter((a) => actionMatches(pattern, a));
}

// Actions an event watch trigger listens to: coalesced entries keep their seq, so a cursor would miss later saves.
export function triggerActionsForPattern(pattern: string): string[] {
  return actionsForPattern(pattern).filter((a) => !isCoalescingAction(a));
}

// Shown when a trigger names an unknown action.
export function actionGroupHints(): string[] {
  const plugins = [...new Set(listPluginAuditActions().map((a) => `plugin.${a.pluginName}.*`))];
  return [...Object.keys(AUDIT_ACTION_GROUPS).map((g) => `${g}.*`), 'request', ...plugins];
}

export function actionLabel(pattern: string): string {
  if (pattern === 'request') return 'other admin request';
  const prefix = wildcardPrefix(pattern);
  if (prefix) {
    const plugin = listPluginAuditActions().find((a) => prefix === `plugin.${a.pluginName}.`);
    return `any ${plugin ? plugin.pluginName : prefix.slice(0, -1).replace(/_/g, ' ')} change`;
  }
  const plugin = pluginAction(pattern);
  if (plugin) return plugin.label;
  return pattern.replace(/[._]/g, ' ');
}
