export type ToolTrace = { toolName: string; ok: boolean; summary: string; ms: number; actionId?: string };

export type AgentPageContext = {
  kind: 'funnel' | 'order' | 'page' | 'domain' | 'none';
  id?: string;
  label?: string;
  path: string;
};

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant' | 'action';
  content: string;
  trace: ToolTrace[] | null;
  tokensIn: number;
  tokensOut: number;
  createdAt: Date;
};

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ActionStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired';

export type ActionPreview = {
  changes: Array<{ field: string; before: string | null; after: string | null }>;
  note?: string;
};

export type AgentActionView = {
  id: string;
  tool: string;
  title: string;
  args: unknown;
  preview: ActionPreview | null;
  destructive: boolean;
  status: ActionStatus;
  error: string | null;
  expiresAt: string;
  // Applied by the assistant under the goal policy, without a card.
  autoApplied?: boolean;
  // Filed as a memory suggestion for someone else to accept, not applied.
  suggested?: boolean;
};
