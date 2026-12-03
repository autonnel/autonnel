import type { AgentPageContext } from '@/lib/agent/types';

export const AGENT_OPEN_EVENT = 'autonnel:agent-open';
export const AGENT_TOGGLE_EVENT = 'autonnel:agent-toggle';

export interface OpenAgentDetail {
  context?: AgentPageContext;
  prompt?: string;
  conversationId?: string;
}

type PendingHolder = { __autonnelAgentPending?: OpenAgentDetail | null };

// The panel may hydrate after the caller; the latest request waits here until a panel takes it.
export function takePendingOpen(): OpenAgentDetail | null {
  const holder = window as unknown as PendingHolder;
  const pending = holder.__autonnelAgentPending ?? null;
  holder.__autonnelAgentPending = null;
  return pending;
}

export function openAgent(detail: OpenAgentDetail = {}): void {
  (window as unknown as PendingHolder).__autonnelAgentPending = detail;
  window.dispatchEvent(new CustomEvent<OpenAgentDetail>(AGENT_OPEN_EVENT, { detail }));
}

export function toggleAgent(): void {
  window.dispatchEvent(new CustomEvent(AGENT_TOGGLE_EVENT));
}

// DashboardLayout marks the body when the signed-in user may use the assistant.
export function agentAvailable(): boolean {
  return typeof document !== 'undefined' && document.body?.dataset.agent === 'on';
}
