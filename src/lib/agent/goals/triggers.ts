import { dayInTimezone } from '../day';
import { ERROR_STREAK } from '../watches/judge-once';
import type { WatchRunView, WatchView } from '../watches/types';
import type { ReviewTriggerReason } from './repository';

export const ALERTS_PER_DAY_BEFORE_REVIEW = 10;
// Covers a whole site day in any timezone.
const ALERT_LOOKBACK_MS = 26 * 3600_000;

export type { ReviewTriggerReason };

export interface ReviewTriggerDeps {
  getWatch(id: string): Promise<WatchView | null>;
  alertRunsSince(goalId: string, since: Date): Promise<Array<{ startedAt: Date | string; notified: unknown }>>;
  markReviewDue(goalId: string, reason: ReviewTriggerReason, now: Date, day: string): Promise<boolean>;
  siteTimezone(): Promise<string>;
}

const notifiedSomeone = (notified: unknown) => Array.isArray(notified) && notified.length > 0;

// `before` is the watch as the run claimed it; the stored row tells what the run changed.
export async function triggerGoalReview(
  before: WatchView,
  run: WatchRunView,
  deps: ReviewTriggerDeps,
  now: Date,
): Promise<ReviewTriggerReason | null> {
  const goalId = before.goalId;
  if (!goalId) return null;
  const after = await deps.getWatch(before.id);
  if (!after) return null;

  let timezone: string | undefined;
  const day = async () => dayInTimezone(now, (timezone ??= await deps.siteTimezone()));

  let reason: ReviewTriggerReason | null = null;
  if (run.outcome === 'paused' && before.state !== 'paused' && after.state === 'paused') reason = 'paused';
  else if (before.consecutiveErrors < ERROR_STREAK && after.consecutiveErrors >= ERROR_STREAK) reason = 'errors';
  else if (run.outcome === 'alert' && notifiedSomeone(run.notified)) {
    const today = await day();
    const rows = await deps.alertRunsSince(goalId, new Date(now.getTime() - ALERT_LOOKBACK_MS));
    const sent = rows.filter((r) => notifiedSomeone(r.notified) && dayInTimezone(new Date(r.startedAt), timezone!) === today).length;
    if (sent > ALERTS_PER_DAY_BEFORE_REVIEW) reason = 'alerts';
  }
  if (!reason) return null;
  return (await deps.markReviewDue(goalId, reason, now, await day())) ? reason : null;
}
