import type { CoreAuditAction } from './actions';

// Actions whose entries are updated in place within the coalescing window, keeping their seq. Only these
// may pass `coalesce: true` to recordAudit, and event watches cannot subscribe to them.
export const COALESCING_AUDIT_ACTIONS = ['page.content_saved'] as const satisfies readonly CoreAuditAction[];
export type CoalescingAuditAction = (typeof COALESCING_AUDIT_ACTIONS)[number];

export const isCoalescingAction = (action: string): action is CoalescingAuditAction =>
  (COALESCING_AUDIT_ACTIONS as readonly string[]).includes(action);

// Actions written once per change; the helper recorders take these.
export type AppendAuditAction = Exclude<CoreAuditAction, CoalescingAuditAction>;
