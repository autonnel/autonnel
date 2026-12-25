import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setPluginRuntimeParts } from '@/lib/plugins/registry';
import type { PluginRuntimeParts } from '@/lib/plugins/registry';
import {
  actionLabel,
  actionMatches,
  actionsForPattern,
  AUDIT_ACTION_GROUPS,
  CORE_AUDIT_ACTIONS,
  featureForAction,
  isKnownAction,
} from './actions';

const parts = (auditActions: PluginRuntimeParts['auditActions'] = {}): PluginRuntimeParts => ({
  checkoutGuards: [],
  storefrontGuards: [],
  conversionSubscribers: [],
  jobHandlers: {},
  settingsPanels: [],
  crons: [],
  orderFacts: [],
  agentTools: [],
  agentGuides: [],
  taggables: [],
  models: {},
  auditActions,
});

afterEach(() => setPluginRuntimeParts(parts()));

describe('audit action registry', () => {
  it('knows core actions and request, not made-up ones', () => {
    expect(isKnownAction('page.deleted')).toBe(true);
    expect(isKnownAction('request')).toBe(true);
    expect(isKnownAction('page.exploded')).toBe(false);
    expect(isKnownAction('page.*')).toBe(false);
  });

  it('maps every core group to a feature', () => {
    expect(featureForAction('page.deleted')).toBe('PAGES');
    expect(featureForAction('template.created')).toBe('PAGES');
    expect(featureForAction('funnel.step_removed')).toBe('FUNNELS');
    expect(featureForAction('experiment.started')).toBe('FUNNELS');
    expect(featureForAction('domain.removed')).toBe('SETTINGS_DOMAINS');
    expect(featureForAction('config.changed')).toBe('SETTINGS_AUDIT');
    expect(featureForAction('membership.suspended')).toBe('SETTINGS_USERS');
    expect(featureForAction('role.created')).toBe('SETTINGS_USERS');
    expect(featureForAction('invitation.created')).toBe('SETTINGS_USERS');
    expect(featureForAction('api_key.created')).toBe('API_KEYS');
    expect(featureForAction('payment_account.bound')).toBe('SETTINGS_PAYMENT');
    expect(featureForAction('agent.settings_changed')).toBe('SETTINGS_AGENT');
    expect(featureForAction('watch.paused')).toBe('AGENT_WATCHES');
    expect(featureForAction('goal.created')).toBe('AGENT_WATCHES');
    expect(featureForAction('goal.deleted')).toBe('AGENT_WATCHES');
    expect(featureForAction('goal.reviewed')).toBe('AGENT_WATCHES');
    expect(featureForAction('goal.paused')).toBe('AGENT_WATCHES');
    expect(featureForAction('goal.resumed')).toBe('AGENT_WATCHES');
    expect(featureForAction('tag_key.created')).toBe('SETTINGS_TAGS');
    expect(featureForAction('tag_value.moved')).toBe('SETTINGS_TAGS');
    expect(featureForAction('request')).toBe('SETTINGS_AUDIT');
    expect(featureForAction('nope.x')).toBeNull();
    for (const action of CORE_AUDIT_ACTIONS) expect(featureForAction(action), action).not.toBeNull();
  });

  it('reads plugin actions and their declared feature from the plugin registry', () => {
    setPluginRuntimeParts(parts({ '@autonnel/plugin-cloaking': { 'rule_set.changed': { feature: 'cloaking.edit', label: 'Cloaking rule set changed' } } }));
    const action = 'plugin.@autonnel/plugin-cloaking.rule_set.changed';
    expect(isKnownAction(action)).toBe(true);
    expect(featureForAction(action)).toBe('CLOAKING_EDIT');
    expect(actionLabel(action)).toBe('Cloaking rule set changed');
    expect(actionsForPattern('plugin.@autonnel/plugin-cloaking.*')).toEqual([action]);
    expect(isKnownAction('plugin.@autonnel/plugin-cloaking.other')).toBe(false);
  });

  it('expands exact names and prefix.* patterns to known actions', () => {
    expect(actionsForPattern('page.deleted')).toEqual(['page.deleted']);
    expect(actionsForPattern('funnel.*')).toContain('funnel.step_removed');
    expect(actionsForPattern('funnel.*').every((a) => a.startsWith('funnel.'))).toBe(true);
    expect(actionsForPattern('nope.*')).toEqual([]);
    expect(actionsForPattern('page.nope')).toEqual([]);
    expect(actionsForPattern('*')).toEqual([]);
  });

  it('matches actions against patterns', () => {
    expect(actionMatches('page.*', 'page.deleted')).toBe(true);
    expect(actionMatches('page.*', 'pages.deleted')).toBe(false);
    expect(actionMatches('page.deleted', 'page.deleted')).toBe(true);
    expect(actionMatches('page.deleted', 'page.deleted_x')).toBe(false);
  });

  it('labels actions for readings', () => {
    expect(actionLabel('page.slug_changed')).toBe('page slug changed');
    expect(actionLabel('page.*')).toBe('any page change');
    expect(actionLabel('request')).toBe('other admin request');
  });

  it('has a feature for every group', () => {
    for (const action of CORE_AUDIT_ACTIONS) {
      if (action === 'request') continue;
      expect(Object.keys(AUDIT_ACTION_GROUPS)).toContain(action.split('.')[0]);
    }
  });
});

const SRC = join(__dirname, '..', '..');
const AUDIT_IMPORT = /from '(@\/lib\/audit\/(record|snapshot)|\.\/(record|snapshot)|\.\.\/audit\/record)'/;
const DOTTED = /['`"]([a-z_]+\.[a-z_]+|request)['`"]/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

// Literals passed as an action: `action: '...'`, `action = cond ? '...' : '...'`, or a helper's argument
// on a recordXxx(...) line. New recorders that invent names fail here.
function emittedActions(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split('\n')) {
    const at = line.search(/\baction\b\s*[:=]|\brecord[A-Z]\w*\(/);
    if (at < 0) continue;
    for (const m of line.slice(at).matchAll(DOTTED)) found.push(m[1]);
  }
  return found;
}

describe('recorders use registered actions', () => {
  it('every action literal next to an audit recorder is a core action', () => {
    const unknown: string[] = [];
    let seen = 0;
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      if (!AUDIT_IMPORT.test(text) || file.endsWith(join('audit', 'actions.ts'))) continue;
      for (const action of emittedActions(text)) {
        seen++;
        if (!(CORE_AUDIT_ACTIONS as readonly string[]).includes(action)) unknown.push(`${relative(SRC, file)}: ${action}`);
      }
    }
    expect(unknown).toEqual([]);
    expect(seen).toBeGreaterThan(60);
  });
});

describe('coalescing actions', () => {
  it('are kept out of trigger wildcards', async () => {
    const { triggerActionsForPattern, actionsForPattern, COALESCING_AUDIT_ACTIONS } = await import('./actions');
    expect(COALESCING_AUDIT_ACTIONS).toEqual(['page.content_saved']);
    expect(actionsForPattern('page.*')).toContain('page.content_saved');
    expect(triggerActionsForPattern('page.*')).not.toContain('page.content_saved');
    expect(triggerActionsForPattern('page.*')).toContain('page.published');
  });
});
