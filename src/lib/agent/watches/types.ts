import type { WatchSpec } from './spec';

export type WatchState = 'ok' | 'alerting' | 'error' | 'paused';
export type WatchManager = 'agent';
export type WatchOutcome = 'ok' | 'alert' | 'recovered' | 'error' | 'skipped' | 'paused';

export interface NotifyResult {
  channel: string;
  status: string;
  error?: string;
}

// Collection (forEach) watches: where the rotation through the collection stands.
export interface ForeachState {
  // The last key checked in this rotation; null starts the next run at the first item.
  lastKey: string | null;
  rotationStartedAt: string;
  rotationRuns: number;
  // Collection size at the last run.
  total: number;
  // Runs the last complete rotation took.
  lastRotationRuns: number | null;
  coverageWarnedAt: string | null;
  // Checked items have key rows, so an item without one is new.
  tracked?: boolean;
}

export interface WatchView {
  id: string;
  ownerId: string;
  name: string;
  sentence: string;
  spec: WatchSpec;
  state: WatchState;
  pausedReason: string | null;
  consecutiveErrors: number;
  nextRunAt: string;
  lastRunAt: string | null;
  lastAlertAt: string | null;
  lockedUntil: string | null;
  linkOrigin: string | null;
  // Event watches: the last processed audit_log.seq, as a decimal string.
  eventCursor: string | null;
  foreachState: ForeachState | null;
  goalId: string | null;
  // 'agent' when the assistant created the watch for a goal.
  managedBy: WatchManager | null;
  createdAt: string;
  updatedAt: string;
}

export interface WatchRunView {
  id: string;
  watchId: string;
  startedAt: string;
  ms: number;
  outcome: WatchOutcome;
  values: unknown | null;
  observation: unknown | null;
  error: string | null;
  notified: NotifyResult[] | null;
}
