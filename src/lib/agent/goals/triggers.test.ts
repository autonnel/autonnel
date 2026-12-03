import { describe, it, expect, vi } from 'vitest';
import type { WatchRunView, WatchView } from '../watches/types';
import { ALERTS_PER_DAY_BEFORE_REVIEW, triggerGoalReview, type ReviewTriggerDeps } from './triggers';

const NOW = new Date('2026-12-03T10:00:00Z');

const watch = (over: Partial<WatchView> = {}): WatchView => ({
  id: 'w1',
  ownerId: 'u1',
  name: 'Paid drop',
  sentence: 's',
  spec: {} as any,
  state: 'ok',
  pausedReason: null,
  consecutiveErrors: 0,
  nextRunAt: NOW.toISOString(),
  lastRunAt: null,
  lastAlertAt: null,
  lockedUntil: null,
  linkOrigin: null,
  eventCursor: null,
  foreachState: null,
  goalId: 'g1',
  managedBy: 'agent',
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...over,
});

const run = (over: Partial<WatchRunView> = {}): WatchRunView => ({
  id: 'r1',
  watchId: 'w1',
  startedAt: NOW.toISOString(),
  ms: 10,
  outcome: 'ok',
  values: null,
  observation: null,
  error: null,
  notified: null,
  ...over,
});

const sent = [{ channel: 'Me', status: 'sent' }];

function deps(after: WatchView | null, alertRuns: Array<{ startedAt: Date; notified: unknown }> = [], timezone = 'UTC') {
  return {
    getWatch: vi.fn(async () => after),
    alertRunsSince: vi.fn(async () => alertRuns),
    markReviewDue: vi.fn(async () => true),
    siteTimezone: vi.fn(async () => timezone),
  } satisfies ReviewTriggerDeps;
}

const alertsAt = (count: number, at: Date, notified: unknown = sent) => Array.from({ length: count }, () => ({ startedAt: at, notified }));

describe('triggerGoalReview', () => {
  it('ignores watches outside a goal without reading anything', async () => {
    const d = deps(watch({ goalId: null }));
    expect(await triggerGoalReview(watch({ goalId: null, consecutiveErrors: 2 }), run({ outcome: 'error' }), d, NOW)).toBeNull();
    expect(d.getWatch).not.toHaveBeenCalled();
    expect(d.markReviewDue).not.toHaveBeenCalled();
  });

  it('marks an errors review when a goal watch reaches 3 consecutive errors, on the site day', async () => {
    const d = deps(watch({ consecutiveErrors: 3, state: 'error' }), [], 'Pacific/Auckland');
    expect(await triggerGoalReview(watch({ consecutiveErrors: 2 }), run({ outcome: 'error' }), d, NOW)).toBe('errors');
    expect(d.markReviewDue).toHaveBeenCalledWith('g1', 'errors', NOW, '2026-12-03');
    const late = deps(watch({ consecutiveErrors: 3, state: 'error' }), [], 'Pacific/Kiritimati');
    await triggerGoalReview(watch({ consecutiveErrors: 2 }), run({ outcome: 'error' }), late, new Date('2026-12-03T11:00:00Z'));
    expect((late.markReviewDue.mock.calls[0] as unknown[])[3]).toBe('2026-12-04');
  });

  it('an error streak that keeps going does not trigger again', async () => {
    const d = deps(watch({ consecutiveErrors: 4, state: 'error' }));
    expect(await triggerGoalReview(watch({ consecutiveErrors: 3, state: 'error' }), run({ outcome: 'error' }), d, NOW)).toBeNull();
    const early = deps(watch({ consecutiveErrors: 2 }));
    expect(await triggerGoalReview(watch({ consecutiveErrors: 1 }), run({ outcome: 'error' }), early, NOW)).toBeNull();
    expect(d.markReviewDue).not.toHaveBeenCalled();
    expect(early.markReviewDue).not.toHaveBeenCalled();
  });

  it('marks a paused review when the system pauses a goal watch', async () => {
    const d = deps(watch({ state: 'paused', pausedReason: 'Owner lost access' }));
    expect(await triggerGoalReview(watch(), run({ outcome: 'paused' }), d, NOW)).toBe('paused');
    expect(d.markReviewDue).toHaveBeenCalledWith('g1', 'paused', NOW, '2026-12-03');
  });

  it('a pause the user made during the run is not a system pause', async () => {
    const d = deps(watch({ state: 'paused' }));
    expect(await triggerGoalReview(watch(), run({ outcome: 'ok' }), d, NOW)).toBeNull();
    const already = deps(watch({ state: 'paused' }));
    expect(await triggerGoalReview(watch({ state: 'paused' }), run({ outcome: 'paused' }), already, NOW)).toBeNull();
  });

  it(`marks an alerts review once the goal sent more than ${ALERTS_PER_DAY_BEFORE_REVIEW} alert notifications in the site day`, async () => {
    expect(ALERTS_PER_DAY_BEFORE_REVIEW).toBe(10);
    const today = new Date('2026-12-03T01:00:00Z');
    const yesterday = new Date('2026-12-02T23:00:00Z');
    const ten = deps(watch({ state: 'alerting' }), [...alertsAt(10, today), ...alertsAt(5, yesterday)]);
    expect(await triggerGoalReview(watch(), run({ outcome: 'alert', notified: sent }), ten, NOW)).toBeNull();
    expect(ten.alertRunsSince).toHaveBeenCalledWith('g1', expect.any(Date));
    expect(ten.markReviewDue).not.toHaveBeenCalled();

    const eleven = deps(watch({ state: 'alerting' }), alertsAt(11, today));
    expect(await triggerGoalReview(watch(), run({ outcome: 'alert', notified: sent }), eleven, NOW)).toBe('alerts');
    expect(eleven.markReviewDue).toHaveBeenCalledWith('g1', 'alerts', NOW, '2026-12-03');
  });

  it('counts only alert runs that notified someone', async () => {
    const today = new Date('2026-12-03T01:00:00Z');
    const d = deps(watch({ state: 'alerting' }), [...alertsAt(10, today), ...alertsAt(5, today, null), ...alertsAt(5, today, [])]);
    expect(await triggerGoalReview(watch(), run({ outcome: 'alert', notified: sent }), d, NOW)).toBeNull();
    const quiet = deps(watch({ state: 'alerting' }), alertsAt(20, today));
    expect(await triggerGoalReview(watch(), run({ outcome: 'alert', notified: null }), quiet, NOW)).toBeNull();
    expect(quiet.alertRunsSince).not.toHaveBeenCalled();
  });

  it('reports nothing when the review was not marked (already due or past the daily cap)', async () => {
    const d = deps(watch({ consecutiveErrors: 3, state: 'error' }));
    d.markReviewDue.mockResolvedValueOnce(false);
    expect(await triggerGoalReview(watch({ consecutiveErrors: 2 }), run({ outcome: 'error' }), d, NOW)).toBeNull();
  });

  it('does nothing when the watch was deleted during the run', async () => {
    const d = deps(null);
    expect(await triggerGoalReview(watch({ consecutiveErrors: 2 }), run({ outcome: 'error' }), d, NOW)).toBeNull();
    expect(d.markReviewDue).not.toHaveBeenCalled();
  });
});
