import type { AuditAction } from './actions';
import type { CoalescingAuditAction } from './coalescing';

export type AuditActorKind = 'session' | 'rest' | 'mcp' | 'agent' | 'watch' | 'cron' | 'cli' | 'system';

export const AUDIT_ACTOR_KINDS: readonly AuditActorKind[] = ['session', 'rest', 'mcp', 'agent', 'watch', 'cron', 'cli', 'system'];

export interface AuditActor {
  kind: AuditActorKind;
  userId?: string;
  apiKeyId?: string;
  agentActionId?: string;
  ip?: string;
  userAgent?: string;
  requestPath?: string;
}

export type AuditValue = string | number | boolean | null;

export interface AuditChange {
  field: string;
  before: AuditValue;
  after: AuditValue;
}

// A page as it was before the change: callers that delete or detach pages capture this first,
// because the deferred write runs after the change and could no longer read it.
export interface AuditPageRef {
  pageId: string;
  url: string | null;
  funnelIds: string[];
}

export interface AuditPageContext {
  pageId: string;
  url: string | null;
  funnelId: string | null;
  visits3d: number;
  adVisits3d: number;
}

// `scoped` entries are about pages or funnels and are shown only to readers who can see one of
// `funnelIds`; the rest are tenant-wide.
export interface AuditContext {
  scoped: boolean;
  funnelIds: string[];
  pages: AuditPageContext[];
}

// funnelIds scopes an entry with no pages (an experiment) to the funnels it belongs to.
export interface AuditContextInput {
  pageIds?: string[];
  pageRefs?: AuditPageRef[];
  funnelIds?: string[];
}

interface AuditEntryFields {
  entityType: string;
  entityId?: string | null;
  entityLabel?: string | null;
  summary: string;
  changes?: AuditChange[];
  context?: AuditContextInput;
}

export type AuditEntryInput = AuditEntryFields &
  ({ action: CoalescingAuditAction; coalesce?: boolean } | { action: Exclude<AuditAction, CoalescingAuditAction>; coalesce?: false });

export interface AuditEntryView {
  id: string;
  seq: string;
  occurredAt: string;
  actorKind: AuditActorKind;
  actorUserId: string | null;
  apiKeyId: string | null;
  agentActionId: string | null;
  actorLabel: string;
  ip: string | null;
  userAgent: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  summary: string;
  changes: AuditChange[] | null;
  context: AuditContext | null;
  requestPath: string | null;
}
