import type {
  AuthProvider,
  ComponentRef,
  MenuItem,
  PolicyHooks,
  SingleValueSlotId,
  ListSlotId,
  PluginConversion,
  PluginJobHandler,
  PluginRuntime,
  PluginAuditActionDef,
  PluginSettingsPanel,
  PluginAgentTool,
  PluginAgentGuide,
  PluginTaggable,
  PluginCron,
  OrderFact,
  StorefrontGuard,
  CheckoutGuard,
} from './types';

export interface ConversionSubscriber {
  pluginName: string;
  handle: (conversion: PluginConversion, runtime: PluginRuntime) => Promise<void>;
}

export interface PluginJobHandlerEntry {
  pluginName: string;
  handle: PluginJobHandler;
}

export interface PluginCronEntry {
  pluginName: string;
  cron: PluginCron;
}

export interface OrderFactsEntry {
  pluginName: string;
  orderFacts: (runtime: PluginRuntime, order: { saleRef: string; paymentProvider: string | null }) => Promise<OrderFact[]>;
}

export interface StorefrontGuardEntry {
  pluginName: string;
  handle: StorefrontGuard;
}

export interface CheckoutGuardEntry {
  pluginName: string;
  handle: CheckoutGuard;
}

export interface PluginRuntimeParts {
  checkoutGuards: CheckoutGuardEntry[];
  storefrontGuards: StorefrontGuardEntry[];
  conversionSubscribers: ConversionSubscriber[];
  jobHandlers: Record<string, PluginJobHandlerEntry>;
  settingsPanels: PluginSettingsPanel[];
  crons: PluginCronEntry[];
  orderFacts: OrderFactsEntry[];
  agentTools: Array<{ pluginName: string; tool: PluginAgentTool }>;
  agentGuides: Array<{ pluginName: string; guide: PluginAgentGuide }>;
  taggables: Array<{ pluginName: string; taggable: PluginTaggable }>;
  models: Record<string, string[]>;
  auditActions: Record<string, Record<string, PluginAuditActionDef>>;
}
import { DEFAULT_POLICY_HOOKS } from '@/lib/hooks/policy/defaults';

interface PluginRegistryState {
  activeAuthProvider: AuthProvider | undefined;
  loginExtras: Array<() => Promise<string | undefined> | string | undefined>;
  activePolicyHooks: Required<PolicyHooks>;
  activeSingleSlots: Partial<Record<SingleValueSlotId, ComponentRef>>;
  activeMenuAppend: MenuItem[];
  activeSidebarSystemAppend: MenuItem[];
  activeSidebarWorkspaceAppend: MenuItem[];
  activeAnalyticsTabsAppend: MenuItem[];
  activeFunnelTabsAppend: MenuItem[];
  activeNavHidden: string[];
  runtimeParts: PluginRuntimeParts;
  publicPluginPrefixes: string[];
  publicPluginPaths: string[];
}

const EMPTY_RUNTIME_PARTS: PluginRuntimeParts = { checkoutGuards: [], storefrontGuards: [], conversionSubscribers: [], jobHandlers: {}, settingsPanels: [], crons: [], orderFacts: [], agentTools: [], agentGuides: [], taggables: [], models: {}, auditActions: {} };

const STATE_KEY = Symbol.for('autonnel.plugins.registry.state');

function getState(): PluginRegistryState {
  const g = globalThis as unknown as { [k: symbol]: PluginRegistryState | undefined };
  let state = g[STATE_KEY];
  if (!state) {
    state = {
      activeAuthProvider: undefined,
      loginExtras: [],
      activePolicyHooks: DEFAULT_POLICY_HOOKS,
      activeSingleSlots: {},
      activeMenuAppend: [],
      activeSidebarSystemAppend: [],
      activeSidebarWorkspaceAppend: [],
      activeAnalyticsTabsAppend: [],
      activeFunnelTabsAppend: [],
      activeNavHidden: [],
      runtimeParts: EMPTY_RUNTIME_PARTS,
      publicPluginPrefixes: [],
      publicPluginPaths: [],
    };
    g[STATE_KEY] = state;
  }
  return state;
}

export function setActiveAuthProvider(provider: AuthProvider | undefined): void {
  getState().activeAuthProvider = provider;
}

export function getActiveAuthProvider(): AuthProvider | undefined {
  return getState().activeAuthProvider;
}

export function registerLoginExtras(
  fn: () => Promise<string | undefined> | string | undefined,
): void {
  getState().loginExtras.push(fn);
}

export async function getLoginExtras(): Promise<string> {
  const out: string[] = [];
  for (const fn of getState().loginExtras) {
    try {
      const html = await fn();
      if (html) out.push(html);
    } catch {
      // Never block the login page on a broken extra.
    }
  }
  return out.join('\n');
}

export function setActivePolicyHooks(hooks: Required<PolicyHooks>): void {
  getState().activePolicyHooks = hooks;
}

export function getPolicyHooks(): Required<PolicyHooks> {
  return getState().activePolicyHooks;
}

export interface ActiveUiSlots {
  single: Partial<Record<SingleValueSlotId, ComponentRef>>;
  menuAppend: MenuItem[];
  sidebarSystemAppend: MenuItem[];
  sidebarWorkspaceAppend: MenuItem[];
  analyticsTabsAppend: MenuItem[];
  funnelTabsAppend: MenuItem[];
  navHidden: string[];
}

export function setActiveUiSlots(parts: ActiveUiSlots): void {
  const state = getState();
  state.activeSingleSlots = parts.single;
  state.activeMenuAppend = parts.menuAppend;
  state.activeSidebarSystemAppend = parts.sidebarSystemAppend;
  state.activeSidebarWorkspaceAppend = parts.sidebarWorkspaceAppend;
  state.activeAnalyticsTabsAppend = parts.analyticsTabsAppend;
  state.activeFunnelTabsAppend = parts.funnelTabsAppend;
  state.activeNavHidden = parts.navHidden;
}

export function getUiSlot(id: SingleValueSlotId): ComponentRef | undefined {
  return getState().activeSingleSlots[id];
}

export function getUiSlotList(id: ListSlotId): MenuItem[] {
  if (id === 'settings.menu.append') return getState().activeMenuAppend;
  if (id === 'sidebar.system.append') return getState().activeSidebarSystemAppend;
  if (id === 'sidebar.workspace.append') return getState().activeSidebarWorkspaceAppend;
  if (id === 'analytics.tabs.append') return getState().activeAnalyticsTabsAppend;
  if (id === 'funnel.tabs.append') return getState().activeFunnelTabsAppend;
  return [];
}

export function getSidebarSystemAppend(): MenuItem[] {
  return getState().activeSidebarSystemAppend;
}

export function getSidebarWorkspaceAppend(): MenuItem[] {
  return getState().activeSidebarWorkspaceAppend;
}

export function getAnalyticsTabsAppend(): MenuItem[] {
  return getState().activeAnalyticsTabsAppend;
}

export function getFunnelTabsAppend(): MenuItem[] {
  return getState().activeFunnelTabsAppend;
}

export function getCheckoutGuards(): CheckoutGuardEntry[] {
  return getState().runtimeParts.checkoutGuards;
}

export function getStorefrontGuards(): StorefrontGuardEntry[] {
  return getState().runtimeParts.storefrontGuards;
}

export function getNavHidden(): string[] {
  return getState().activeNavHidden;
}

export function setPluginRuntimeParts(parts: PluginRuntimeParts): void {
  getState().runtimeParts = parts;
}

export function getConversionSubscribers(): ConversionSubscriber[] {
  return getState().runtimeParts.conversionSubscribers;
}

export function getPluginJobHandlers(): Record<string, PluginJobHandlerEntry> {
  return getState().runtimeParts.jobHandlers;
}

export function getPluginCrons(): PluginCronEntry[] {
  return getState().runtimeParts.crons;
}

export function getPluginOrderFacts(): OrderFactsEntry[] {
  return getState().runtimeParts.orderFacts;
}

export function getPluginAgentTools(): Array<{ pluginName: string; tool: PluginAgentTool }> {
  return getState().runtimeParts.agentTools;
}

export function getPluginAgentGuides(): Array<{ pluginName: string; guide: PluginAgentGuide }> {
  return getState().runtimeParts.agentGuides;
}

export function getPluginTaggables(): Array<{ pluginName: string; taggable: PluginTaggable }> {
  return getState().runtimeParts.taggables;
}

export function getPluginModels(pluginName: string): string[] {
  return getState().runtimeParts.models[pluginName] ?? [];
}

export function getPluginAuditActions(pluginName: string): Record<string, PluginAuditActionDef> {
  return getState().runtimeParts.auditActions[pluginName] ?? {};
}

export function listPluginAuditActions(): Array<PluginAuditActionDef & { action: string; pluginName: string; event: string }> {
  return Object.entries(getState().runtimeParts.auditActions).flatMap(([pluginName, actions]) =>
    Object.entries(actions).map(([event, def]) => ({ action: `plugin.${pluginName}.${event}`, pluginName, event, ...def })),
  );
}

export function getPluginSettingsPanels(): PluginSettingsPanel[] {
  return getState().runtimeParts.settingsPanels;
}

export function getPluginSettingsPanel(id: string): PluginSettingsPanel | undefined {
  return getState().runtimeParts.settingsPanels.find((p) => p.id === id);
}

export function resetUiAndPolicyRegistry(): void {
  const state = getState();
  state.activePolicyHooks = DEFAULT_POLICY_HOOKS;
  state.activeSingleSlots = {};
  state.activeMenuAppend = [];
  state.activeSidebarSystemAppend = [];
  state.activeSidebarWorkspaceAppend = [];
  state.activeAnalyticsTabsAppend = [];
  state.activeFunnelTabsAppend = [];
  state.activeNavHidden = [];
  state.runtimeParts = EMPTY_RUNTIME_PARTS;
  state.publicPluginPrefixes = [];
  state.publicPluginPaths = [];
}

export function setPublicPluginPrefixes(prefixes: string[]): void {
  getState().publicPluginPrefixes = prefixes;
}

export function setPublicPluginPaths(paths: string[]): void {
  getState().publicPluginPaths = paths;
}

export function getPublicPluginPaths(): string[] {
  return getState().publicPluginPaths;
}

export function getPublicPluginPrefixes(): string[] {
  return getState().publicPluginPrefixes;
}
