import { CORE_FUNNEL_TAB_IDS } from '@/lib/dashboard/funnel-tab-ids';
import type { AutonnelPlugin, AdsPlatformMeta, PolicyHooks } from '@/lib/plugins/types';
import {
  setActiveAuthProvider,
  registerLoginExtras,
  setActivePolicyHooks,
  setActiveUiSlots,
  setPluginRuntimeParts,
  setPublicPluginPrefixes,
  setPublicPluginPaths,
  type ActiveUiSlots,
  type PluginRuntimeParts,
} from '@/lib/plugins/registry';
import { DEFAULT_POLICY_HOOKS } from '@/lib/hooks/policy/defaults';
import { setPluginAdsPlatforms } from '@/lib/adapters/ads/platform-registry';
import {
  setPluginPaymentProviders,
  listPluginPaymentSlugs as previousPluginPaymentSlugs,
  type PluginPaymentProviderEntry,
} from '@/lib/plugins/payment-providers';
import { registerPaymentProvider, unregisterPaymentProvider } from '@/lib/adapters/payment/registry';
import { IncompatiblePluginError, InvalidPluginContractError } from '@/lib/plugins/errors';
import { satisfiesRange } from '@/lib/plugins/semver-range';
import { parsePluginSchema } from '@/lib/plugins/schema-extension';
import { pluginToolName } from '@/lib/plugins/agent-tool-name';
import { createRequire } from 'node:module';
import { isCloudflareRuntime } from '@/lib/runtime/env';
import { setPluginFeatures, type PluginFeatureDef } from '@/modules/shared-kernel/plugin-features';
import { FEATURES as CORE_FEATURE_KEYS } from '@/modules/identity/infra/feature-catalog';

let autonnelVersion: string | null | undefined;

// Read lazily: registerPlugins also runs inside the worker bundle, where package.json is not on
// disk. The build-time call already enforced the ranges, so the runtime call skips the check.
function readAutonnelVersion(): string | null {
  if (autonnelVersion === undefined) {
    if (isCloudflareRuntime()) return (autonnelVersion = null);
    try {
      autonnelVersion = (createRequire(import.meta.url)('../../package.json') as { version: string }).version;
    } catch {
      autonnelVersion = null;
    }
  }
  return autonnelVersion;
}

function assertEngineCompatible(p: AutonnelPlugin): void {
  const range = p.engines?.autonnel;
  if (!range) return;
  const version = readAutonnelVersion();
  if (version && !satisfiesRange(version, range)) {
    throw new IncompatiblePluginError(p.name, range, version);
  }
}

const PLUGIN_JOB_KIND_PREFIX = 'plugin.';
const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const PLUGIN_CRON_NAME = /^plugin\.[a-z0-9][a-z0-9.-]{0,63}$/;
const MIN_CRON_INTERVAL_MS = 60_000;

function collectCrons(p: AutonnelPlugin, parts: PluginRuntimeParts): void {
  for (const cron of p.crons ?? []) {
    if (!PLUGIN_CRON_NAME.test(cron.name)) {
      throw new InvalidPluginContractError(p.name, `cron name "${cron.name}" must match ${PLUGIN_CRON_NAME}`);
    }
    const owner = parts.crons.find((c) => c.cron.name === cron.name);
    if (owner) {
      throw new InvalidPluginContractError(p.name, `cron "${cron.name}" is already registered by ${owner.pluginName}`);
    }
    if (!Number.isInteger(cron.intervalMs) || cron.intervalMs < MIN_CRON_INTERVAL_MS) {
      throw new InvalidPluginContractError(p.name, `cron "${cron.name}" intervalMs must be an integer >= ${MIN_CRON_INTERVAL_MS}`);
    }
    parts.crons.push({ pluginName: p.name, cron });
  }
}

const isKnownFeature = (p: AutonnelPlugin, feature: string) =>
  (CORE_FEATURE_KEYS as readonly string[]).includes(feature) ||
  (p.features ?? []).some((f) => f.id === feature);

const AGENT_TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const REST_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function assertToolRest(p: AutonnelPlugin, name: string, rest: { method: string; path: string }): void {
  const fail = (message: string) => new InvalidPluginContractError(p.name, `agent tool "${name}" ${message}`);
  if (!REST_METHODS.includes(rest.method)) throw fail(`rest method "${rest.method}" must be one of ${REST_METHODS.join(', ')}`);
  if (!rest.path.startsWith('/api/v1.1/')) throw fail(`rest path "${rest.path}" must start with /api/v1.1/`);
  const pattern = rest.path.replace(/:([A-Za-z0-9_]+)/g, '[$1]');
  if (!(p.routes ?? []).some((r) => r.pattern === pattern)) throw fail(`rest path "${rest.path}" has no route "${pattern}" in the plugin`);
}

function collectAgentTools(p: AutonnelPlugin, parts: PluginRuntimeParts): void {
  for (const tool of p.agentTools ?? []) {
    if (!AGENT_TOOL_NAME.test(tool.name)) {
      throw new InvalidPluginContractError(p.name, `agent tool name "${tool.name}" must match ${AGENT_TOOL_NAME}`);
    }
    if (!isKnownFeature(p, tool.requiredFeature)) {
      throw new InvalidPluginContractError(p.name, `agent tool "${tool.name}" requiredFeature "${tool.requiredFeature}" must be a core feature or one of the plugin's own features`);
    }
    if (tool.rest) assertToolRest(p, tool.name, tool.rest);
    const full = pluginToolName(p.name, tool.name);
    if (!AGENT_TOOL_NAME.test(full)) {
      throw new InvalidPluginContractError(p.name, `agent tool "${full}" must match ${AGENT_TOOL_NAME}`);
    }
    const owner = parts.agentTools.find((t) => pluginToolName(t.pluginName, t.tool.name) === full);
    if (owner) throw new InvalidPluginContractError(p.name, `agent tool "${full}" is already registered by ${owner.pluginName}`);
    parts.agentTools.push({ pluginName: p.name, tool });
  }
}

const AGENT_GUIDE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AGENT_GUIDE_MAX_BYTES = 6 * 1024;

function collectAgentGuides(p: AutonnelPlugin, parts: PluginRuntimeParts): void {
  const seen = new Set<string>();
  for (const guide of p.agentGuides ?? []) {
    if (!AGENT_GUIDE_KEY.test(guide.key)) throw new InvalidPluginContractError(p.name, `agent guide key "${guide.key}" must match ${AGENT_GUIDE_KEY}`);
    if (seen.has(guide.key)) throw new InvalidPluginContractError(p.name, `agent guide "${guide.key}" is declared twice`);
    if (!guide.title.trim() || !guide.body.trim()) throw new InvalidPluginContractError(p.name, `agent guide "${guide.key}" needs a title and a body`);
    if (guide.summary.length > 160) throw new InvalidPluginContractError(p.name, `agent guide "${guide.key}" summary is over 160 characters`);
    if (new TextEncoder().encode(guide.body).length > AGENT_GUIDE_MAX_BYTES) throw new InvalidPluginContractError(p.name, `agent guide "${guide.key}" is over 6 KB`);
    seen.add(guide.key);
    parts.agentGuides.push({ pluginName: p.name, guide });
  }
}

const TAGGABLE_TYPE = /^plugin:[a-z0-9][a-z0-9-]{0,62}$/;

function collectTaggables(p: AutonnelPlugin, parts: PluginRuntimeParts): void {
  for (const taggable of p.taggables ?? []) {
    if (!TAGGABLE_TYPE.test(taggable.type)) throw new InvalidPluginContractError(p.name, `taggable type "${taggable.type}" must match ${TAGGABLE_TYPE}`);
    if (!taggable.label?.trim() || !taggable.plural?.trim()) throw new InvalidPluginContractError(p.name, `taggable type "${taggable.type}" needs a label and a plural`);
    const owner = parts.taggables.find((t) => t.taggable.type === taggable.type);
    if (owner) throw new InvalidPluginContractError(p.name, `taggable type "${taggable.type}" is already registered by ${owner.pluginName}`);
    parts.taggables.push({ pluginName: p.name, taggable });
  }
}

const AUDIT_EVENT_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

function collectAuditActions(p: AutonnelPlugin, parts: PluginRuntimeParts): void {
  const actions: PluginRuntimeParts['auditActions'][string] = {};
  for (const [event, def] of Object.entries(p.auditActions ?? {})) {
    if (!AUDIT_EVENT_NAME.test(event)) {
      throw new InvalidPluginContractError(p.name, `audit action "${event}" must match ${AUDIT_EVENT_NAME}`);
    }
    if (!isKnownFeature(p, def?.feature)) {
      throw new InvalidPluginContractError(p.name, `audit action "${event}" feature "${def?.feature}" must be a core feature or one of the plugin's own features`);
    }
    if (typeof def.label !== 'string' || !def.label.trim()) {
      throw new InvalidPluginContractError(p.name, `audit action "${event}" needs a label`);
    }
    actions[event] = { feature: def.feature, label: def.label.trim() };
  }
  if (Object.keys(actions).length > 0) parts.auditActions[p.name] = actions;
}

function collectRuntimeParts(p: AutonnelPlugin, parts: PluginRuntimeParts, menu: ActiveUiSlots['menuAppend']): void {
  if (p.onConversion) parts.conversionSubscribers.push({ pluginName: p.name, handle: p.onConversion });
  collectCrons(p, parts);
  collectAgentTools(p, parts);
  collectAgentGuides(p, parts);
  collectAuditActions(p, parts);
  collectTaggables(p, parts);
  if (p.orderFacts) parts.orderFacts.push({ pluginName: p.name, orderFacts: p.orderFacts });
  if (p.checkoutGuard) parts.checkoutGuards.push({ pluginName: p.name, handle: p.checkoutGuard });
  if (p.storefrontGuard) parts.storefrontGuards.push({ pluginName: p.name, handle: p.storefrontGuard });
  if (p.schemaExtension) parts.models[p.name] = parsePluginSchema(p.name, p.schemaExtension).models.map((m) => m.name);

  for (const [kind, handle] of Object.entries(p.jobHandlers ?? {})) {
    if (!kind.startsWith(PLUGIN_JOB_KIND_PREFIX)) {
      throw new InvalidPluginContractError(p.name, `job kind "${kind}" must start with "${PLUGIN_JOB_KIND_PREFIX}"`);
    }
    if (parts.jobHandlers[kind]) {
      throw new InvalidPluginContractError(p.name, `job kind "${kind}" is already registered by ${parts.jobHandlers[kind].pluginName}`);
    }
    parts.jobHandlers[kind] = { pluginName: p.name, handle };
  }

  for (const panel of p.settingsPanels ?? []) {
    if (!PANEL_ID_PATTERN.test(panel.id)) {
      throw new InvalidPluginContractError(p.name, `settings panel id "${panel.id}" must match ${PANEL_ID_PATTERN}`);
    }
    if (parts.settingsPanels.some((existing) => existing.id === panel.id)) {
      throw new InvalidPluginContractError(p.name, `settings panel id "${panel.id}" is already registered`);
    }
    parts.settingsPanels.push(panel);
    menu.push({ id: `settings.plugin.${panel.id}`, label: panel.title, href: `/settings/plugins/${panel.id}` });
  }
}

const FEATURE_ID_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
// Grants are matched with separators stripped, so "settings-logs" or "settingslogs" would alias SETTINGS_LOGS.
const featureMatchKey = (key: string) => key.toUpperCase().replace(/[^A-Z0-9]/g, '');
const CORE_FEATURE_MATCH_KEYS = new Set<string>(CORE_FEATURE_KEYS.map(featureMatchKey));

function collectFeatures(p: AutonnelPlugin, into: Map<string, { pluginName: string; def: PluginFeatureDef }>): void {
  for (const def of p.features ?? []) {
    if (!FEATURE_ID_PATTERN.test(def.id)) throw new InvalidPluginContractError(p.name, `feature id "${def.id}" must match ${FEATURE_ID_PATTERN}`);
    const matchKey = featureMatchKey(def.id);
    if (CORE_FEATURE_MATCH_KEYS.has(matchKey)) throw new InvalidPluginContractError(p.name, `feature "${def.id}" collides with a core feature`);
    const owner = into.get(matchKey);
    if (owner) throw new InvalidPluginContractError(p.name, `feature "${def.id}" is already registered by ${owner.pluginName}`);
    if (!def.label?.trim()) throw new InvalidPluginContractError(p.name, `feature "${def.id}" needs a label`);
    into.set(matchKey, { pluginName: p.name, def });
  }
}

const PAYMENT_SLUG = /^[A-Z][A-Z0-9_]{1,31}$/;
const BUILT_IN_PAYMENT_SLUGS = new Set(['STRIPE', 'PAYPAL']);

function collectPaymentProviders(p: AutonnelPlugin, into: Map<string, PluginPaymentProviderEntry>): void {
  for (const [slug, provider] of Object.entries(p.paymentProviders ?? {})) {
    if (BUILT_IN_PAYMENT_SLUGS.has(slug)) throw new InvalidPluginContractError(p.name, `payment provider "${slug}" is a built-in provider`);
    if (!PAYMENT_SLUG.test(slug)) throw new InvalidPluginContractError(p.name, `payment provider "${slug}" must match ${PAYMENT_SLUG}`);
    if (provider.registration.dbProvider !== slug) {
      throw new InvalidPluginContractError(p.name, `payment provider "${slug}" registration.dbProvider must equal its key`);
    }
    const owner = into.get(slug);
    if (owner) throw new InvalidPluginContractError(p.name, `payment provider "${slug}" is already registered by ${owner.pluginName}`);
    into.set(slug, { pluginName: p.name, provider });
  }
}

export const RESERVED_TOP_LEVEL_SEGMENTS = [
  'api', 'account', 'agent', 'settings', 'login', 'register', 'logout', 'setup', 'storefront', 'funnel', 'funnels', 'pages', 'page', 'analytics',
  'auth', 'orders', 'products', 'payment', 'payments', 'cloaking', 'dashboard', 'media', 'n', 'preview', 'marketing', 'marketplace',
  '404', 'api-settings', 'dashboard-preview', 'permissions', 'refunds', 'transactions', 'overview', 'design', 'no-access', 'robots.txt', '_astro', '_image', '_actions',
  '_errors', '_server-islands',
];

interface PublicRoute {
  pluginName: string;
  kind: 'prefix' | 'exact';
  value: string;
}

const withSlash = (path: string) => (path.endsWith('/') ? path : `${path}/`);
const staticPart = (pattern: string) => (pattern.includes('[') ? pattern.slice(0, pattern.indexOf('[')) : pattern);

function toPublicRoute(pluginName: string, pattern: string): PublicRoute {
  const fail = (reason: string) => new InvalidPluginContractError(pluginName, `public route "${pattern}" ${reason}`);
  const dynamic = pattern.includes('[');
  const value = staticPart(pattern);
  if (!value.startsWith('/')) throw fail('must start with /');
  const segments = value.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) throw fail('needs a non-empty static prefix');
  if (dynamic && !value.endsWith('/')) throw fail('must have a static prefix ending with /');
  if (RESERVED_TOP_LEVEL_SEGMENTS.includes(segments[0].toLowerCase())) throw fail(`cannot live under reserved path /${segments[0]}`);
  return { pluginName, kind: dynamic ? 'prefix' : 'exact', value: dynamic ? value : value.replace(/\/+$/, '') };
}

function collectPublicRoutes(plugins: AutonnelPlugin[]): { prefixes: string[]; paths: string[] } {
  const publicRoutes = plugins.flatMap((p) => (p.routes ?? []).filter((r) => r.public).map((r) => toPublicRoute(p.name, r.pattern)));
  for (const pub of publicRoutes) {
    for (const other of plugins) {
      if (other.name === pub.pluginName) continue;
      for (const route of other.routes ?? []) {
        const a = withSlash(pub.value);
        const b = withSlash(staticPart(route.pattern));
        if (a.startsWith(b) || b.startsWith(a)) {
          throw new InvalidPluginContractError(pub.pluginName, `public route "${pub.value}" overlaps route "${route.pattern}" of plugin ${other.name}`);
        }
      }
    }
  }
  return {
    prefixes: publicRoutes.filter((r) => r.kind === 'prefix').map((r) => r.value),
    paths: publicRoutes.filter((r) => r.kind === 'exact').map((r) => r.value),
  };
}

const CORE_ANALYTICS_TAB_IDS = ['overview', 'interest', 'ads'];

export function registerPlugins(plugins: AutonnelPlugin[], options: { checkEngines?: boolean } = {}): void {
  let policyHooks: Required<PolicyHooks> = { ...DEFAULT_POLICY_HOOKS };
  const uiSlots: ActiveUiSlots = { single: {}, menuAppend: [], sidebarSystemAppend: [], sidebarWorkspaceAppend: [], analyticsTabsAppend: [], funnelTabsAppend: [], navHidden: [] };
  const adsPlatforms: AdsPlatformMeta[] = [];
  const runtimeParts: PluginRuntimeParts = { checkoutGuards: [], storefrontGuards: [], conversionSubscribers: [], jobHandlers: {}, settingsPanels: [], crons: [], orderFacts: [], agentTools: [], agentGuides: [], taggables: [], models: {}, auditActions: {} };
  const paymentProviders = new Map<string, PluginPaymentProviderEntry>();
  const features = new Map<string, { pluginName: string; def: PluginFeatureDef }>();
  const publicRoutes = collectPublicRoutes(plugins);

  for (const p of plugins) {
    if (options.checkEngines !== false) assertEngineCompatible(p);
    collectRuntimeParts(p, runtimeParts, uiSlots.menuAppend);
    collectPaymentProviders(p, paymentProviders);
    collectFeatures(p, features);

    if (p.authProvider) {
      setActiveAuthProvider(p.authProvider);
      if (p.authProvider.renderLoginExtras) registerLoginExtras(p.authProvider.renderLoginExtras);
    }

    if (p.policyHooks) policyHooks = { ...policyHooks, ...p.policyHooks };

    if (p.uiSlots) {
      const s = p.uiSlots;
      if (s['settings.storage.replace']) uiSlots.single['settings.storage.replace'] = s['settings.storage.replace'];
      if (s['settings.domains.afterForm']) uiSlots.single['settings.domains.afterForm'] = s['settings.domains.afterForm'];
      if (s['maintenance.toggle.tooltip']) uiSlots.single['maintenance.toggle.tooltip'] = s['maintenance.toggle.tooltip'];
      if (s['topbar.org.name']) uiSlots.single['topbar.org.name'] = s['topbar.org.name'];
      if (s['settings.menu.append']) uiSlots.menuAppend.push(...s['settings.menu.append']);
      if (s['sidebar.system.append']) uiSlots.sidebarSystemAppend.push(...s['sidebar.system.append']);
      if (s['sidebar.workspace.append']) uiSlots.sidebarWorkspaceAppend.push(...s['sidebar.workspace.append']);
      if (s['analytics.tabs.append']) {
        for (const tab of s['analytics.tabs.append']) {
          if (CORE_ANALYTICS_TAB_IDS.includes(tab.id)) throw new InvalidPluginContractError(p.name, `analytics tab id "${tab.id}" collides with a core analytics tab`);
        }
        uiSlots.analyticsTabsAppend.push(...s['analytics.tabs.append']);
      }
      if (s['funnel.tabs.append']) {
        for (const tab of s['funnel.tabs.append']) {
          if ((CORE_FUNNEL_TAB_IDS as readonly string[]).includes(tab.id)) throw new InvalidPluginContractError(p.name, `funnel tab id "${tab.id}" collides with a core funnel tab`);
        }
        uiSlots.funnelTabsAppend.push(...s['funnel.tabs.append']);
      }
      if (s['nav.hidden']) uiSlots.navHidden.push(...s['nav.hidden']);
    }

    if (p.adsPlatforms) adsPlatforms.push(...p.adsPlatforms);
  }

  for (const slug of previousPluginPaymentSlugs()) if (!paymentProviders.has(slug)) unregisterPaymentProvider(slug);
  for (const entry of paymentProviders.values()) registerPaymentProvider(entry.provider.registration);
  setPluginPaymentProviders(paymentProviders);

  setActivePolicyHooks(policyHooks);
  setActiveUiSlots(uiSlots);
  setPluginAdsPlatforms(adsPlatforms);
  setPluginRuntimeParts(runtimeParts);
  setPublicPluginPrefixes(publicRoutes.prefixes);
  setPublicPluginPaths(publicRoutes.paths);
  setPluginFeatures([...features.values()].map((f) => f.def));
}
