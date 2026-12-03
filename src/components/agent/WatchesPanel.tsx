import React, { useCallback, useEffect, useState } from 'react';
import { openAgent } from './open-agent';
import { describeCron } from '@/lib/agent/watches/cron-text';
import ScopedNotes from './ScopedNotes';
import type { GoalWire, WatchRunWire, WatchWire } from '@/lib/agent/watches/api';

interface Props {
  timezone: string;
}

const STATE_STYLE: Record<WatchWire['state'], string> = {
  ok: 'bg-emerald-50 text-emerald-700',
  alerting: 'bg-amber-50 text-amber-700',
  error: 'bg-red-50 text-red-700',
  paused: 'bg-ds-line text-ds-muted',
};

const OUTCOME_STYLE: Record<WatchRunWire['outcome'], string> = {
  ok: 'text-emerald-700',
  recovered: 'text-emerald-700',
  alert: 'text-amber-700',
  error: 'text-red-700',
  skipped: 'text-ds-muted',
  paused: 'text-ds-muted',
};

const TIER_LABEL: Record<WatchWire['tier'], string> = { A: 'Rule', B: 'AI question', C: 'AI investigation' };

const btn = 'rounded-md border border-ds-line px-2.5 py-1 text-xs text-ds-text hover:bg-ds-bg';

function formatTime(iso: string | null, timeZone: string): string {
  if (!iso) return 'never';
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

interface EventValues {
  entries: number;
  skipped: number;
  alerted: Array<{ key: string; action: string; entityLabel: string | null }>;
}

const isEventValues = (values: unknown): values is EventValues =>
  values != null && typeof values === 'object' && Array.isArray((values as EventValues).alerted) && typeof (values as EventValues).entries === 'number';

interface CollectionValues {
  items: number;
  checked: number;
  alerting: number;
  recovered: number;
  errors: number;
  notReached: number;
}

const isCollectionValues = (values: unknown): values is CollectionValues =>
  values != null && typeof values === 'object' && typeof (values as CollectionValues).items === 'number' && typeof (values as CollectionValues).checked === 'number';

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function formatCollectionCounts(v: CollectionValues): string {
  const parts = [`${v.checked} of ${plural(v.items, 'item')} checked`, `${v.alerting} failing`];
  if (v.recovered) parts.push(`${v.recovered} recovered`);
  if (v.errors) parts.push(plural(v.errors, 'error'));
  if (v.notReached) parts.push(`${v.notReached} not reached`);
  return parts.join(', ');
}

function formatEventCounts(values: EventValues): string {
  const skipped = values.skipped ? `, ${values.skipped} outside the owner's funnels skipped` : '';
  return `${plural(values.entries, 'change')} checked${skipped}`;
}

const eventTriggerText = (trigger: string) => `On events: ${trigger.replace(/^When: /, '')}`;

function formatValues(values: unknown, collection = false): string {
  if (values == null || typeof values !== 'object') return '';
  if (isEventValues(values)) return formatEventCounts(values);
  if (collection && isCollectionValues(values)) return formatCollectionCounts(values);
  if ('verdict' in values) {
    const { verdict, reason } = values as { verdict?: unknown; reason?: unknown };
    const label = verdict === true ? 'alert' : verdict === false ? 'no alert' : 'undecided';
    return `AI: ${label}${typeof reason === 'string' && reason ? `. ${reason}` : ''}`;
  }
  return Object.entries(values as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${typeof v === 'number' ? Number(v.toFixed(4)) : String(v ?? 'n/a')}`)
    .join(', ');
}

function reviewStatus(goal: GoalWire, timeZone: string): string {
  if (goal.reviewState === 'no_model') return 'No model: reviews are off';
  if (goal.reviewState === 'budget') return 'AI allowance used up';
  if (goal.reviewState === 'error') return 'The last review failed';
  return goal.lastReviewAt ? `Last review ${formatTime(goal.lastReviewAt, timeZone)}` : 'Not reviewed yet';
}

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Request failed (${res.status})`;
}

export default function WatchesPanel({ timezone }: Props) {
  const [watches, setWatches] = useState<WatchWire[] | null>(null);
  const [goals, setGoals] = useState<GoalWire[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, WatchRunWire[] | 'loading' | string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/agent/watches');
      if (!res.ok) throw new Error(await readError(res));
      const body = (await res.json()) as { watches: WatchWire[]; goals?: GoalWire[] };
      setWatches(body.watches);
      setGoals(body.goals ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadRuns = async (id: string) => {
    setRuns((r) => ({ ...r, [id]: 'loading' }));
    try {
      const res = await fetch(`/api/agent/watches/${id}/runs?limit=20`);
      if (!res.ok) throw new Error(await readError(res));
      const body = (await res.json()) as { runs: WatchRunWire[] };
      setRuns((r) => ({ ...r, [id]: body.runs }));
    } catch (err) {
      setRuns((r) => ({ ...r, [id]: err instanceof Error ? err.message : 'Failed to load runs' }));
    }
  };

  const toggle = (id: string) => {
    if (expanded === id) return setExpanded(null);
    setExpanded(id);
    void loadRuns(id);
  };

  const setPaused = async (w: WatchWire, paused: boolean) => {
    setBusy(w.id);
    setError(null);
    try {
      const res = await fetch(`/api/agent/watches/${w.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused }),
      });
      if (!res.ok) throw new Error(await readError(res));
      await load();
      if (expanded === w.id) void loadRuns(w.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (w: WatchWire) => {
    if (!window.confirm(`Delete the watch "${w.name}" and its run history?`)) return;
    setBusy(w.id);
    setError(null);
    try {
      const res = await fetch(`/api/agent/watches/${w.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res));
      await load();
      if (expanded === w.id) setExpanded(null);
      setRuns((r) => {
        const { [w.id]: _gone, ...rest } = r;
        return rest;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(null);
    }
  };

  const removeGoal = async (goal: GoalWire, count: number) => {
    if (!window.confirm(`Delete the goal "${goal.text}" and its ${plural(count, 'watch', 'watches')}?`)) return;
    setBusy(goal.id);
    setError(null);
    try {
      const res = await fetch(`/api/agent/goals/${goal.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(null);
    }
  };

  const renderWatch = (w: WatchWire) => {
    const open = expanded === w.id;
    const runState = runs[w.id];
    return (
      <React.Fragment key={w.id}>
        <tr className="border-b border-ds-line align-top">
          <td className="py-3 pr-3">
            <button type="button" className="text-left font-medium text-ds-text hover:underline" aria-label={`Show runs for ${w.name}`} aria-expanded={open} aria-controls={`watch-runs-${w.id}`} onClick={() => toggle(w.id)}>
              {w.name}
            </button>
            <div className="mt-0.5 max-w-xs text-xs text-ds-muted">{w.sentence}</div>
          </td>
          <td className="py-3 pr-3">
            <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${w.tier === 'A' ? 'bg-ds-line text-ds-muted' : 'bg-blue-50 text-blue-700'}`}>{TIER_LABEL[w.tier]}</span>
            <div className="mt-1 max-w-[240px] break-words text-xs text-ds-text">{w.reading}</div>
          </td>
          <td className="py-3 pr-3">
            <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${STATE_STYLE[w.state]}`}>{w.state}</span>
            {w.pausedReason && <div className="mt-1 max-w-[200px] text-xs text-ds-muted">{w.pausedReason}</div>}
            {w.collection ? <div className="mt-1 text-xs text-ds-muted">{w.lastRunAt ? `Checks ${plural(w.collectionItems ?? 0, 'item')}` : 'Checks a list of items'}</div> : null}
            {w.alertingKeys ? (
              <div className="mt-1 text-xs text-amber-700">
                {w.collection ? plural(w.alertingKeys, 'item') : plural(w.alertingKeys, 'entity', 'entities')} alerting
              </div>
            ) : null}
          </td>
          <td className="py-3 pr-3 text-ds-text">{w.cron ? (describeCron(w.cron, w.timezone ?? 'UTC') ?? <code className="text-xs">{w.cron}</code>) : w.trigger ? <span className="text-xs">{eventTriggerText(w.trigger)}</span> : '-'}</td>
          <td className="py-3 pr-3 whitespace-nowrap text-ds-text">{w.state === 'paused' ? '-' : w.cron ? formatTime(w.nextRunAt, timezone) : 'On the next change'}</td>
          <td className="py-3 pr-3 whitespace-nowrap text-ds-text">{formatTime(w.lastRunAt, timezone)}</td>
          <td className="py-3 pr-3 text-xs text-ds-text">
            {w.channels.map((c, i) => (
              <div key={i}>{c}</div>
            ))}
          </td>
          <td className="py-3 pr-3 text-ds-text">{w.ownerName ?? 'Unknown'}</td>
          <td className="py-3">
            <div className="flex flex-wrap justify-end gap-1.5">
              <button type="button" className={btn} aria-label={`${w.state === 'paused' ? 'Resume' : 'Pause'} ${w.name}`} disabled={busy === w.id} onClick={() => setPaused(w, w.state !== 'paused')}>
                {w.state === 'paused' ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className={btn} aria-label={`Edit ${w.name} in chat`} onClick={() => openAgent({ prompt: `Change the watch "${w.name}": ` })}>
                Edit in chat
              </button>
              <button type="button" className={`${btn} text-red-700`} aria-label={`Delete ${w.name}`} disabled={busy === w.id} onClick={() => remove(w)}>
                Delete
              </button>
            </div>
          </td>
        </tr>
        {open && (
          <tr className="border-b border-ds-line bg-ds-bg">
            <td colSpan={9} className="px-3 py-3" id={`watch-runs-${w.id}`} role="region" aria-label={`Runs of ${w.name}`}>
              <ScopedNotes scope={`watch:${w.id}`} label={w.name} />
              {runState === 'loading' || runState === undefined ? (
                <p className="text-xs text-ds-muted">Loading runs...</p>
              ) : typeof runState === 'string' ? (
                <p className="text-xs text-red-700">{runState}</p>
              ) : runState.length === 0 ? (
                <p className="text-xs text-ds-muted">No runs yet.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {runState.map((r) => (
                    <li key={r.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
                      <span className="whitespace-nowrap text-ds-muted">{formatTime(r.startedAt, timezone)}</span>
                      <span className={`font-medium ${OUTCOME_STYLE[r.outcome]}`}>{r.outcome}</span>
                      {formatValues(r.values, w.collection) && <span className="text-ds-text">{formatValues(r.values, w.collection)}</span>}
                      {isEventValues(r.values) && r.values.alerted.length > 0 && (
                        <ul className="basis-full space-y-0.5 pl-3 text-ds-text">
                          {r.values.alerted.map((e) => (
                            <li key={e.key}>
                              <span className="text-ds-muted">{e.action}</span> {e.entityLabel ?? e.key}
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.error && <span className={r.outcome === 'paused' ? 'text-ds-muted' : 'text-red-700'}>{r.error}</span>}
                      {r.outcome === 'paused' && !r.error && !r.notified?.length && w.pausedReason && (
                        <span className="text-ds-muted">{w.pausedReason}</span>
                      )}
                      {r.notified && r.notified.length > 0 && (
                        <span className="text-ds-muted">
                          {r.notified.map((n) => `${n.channel}: ${n.status}${n.error ? ` (${n.error})` : ''}`).join('; ')}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </td>
          </tr>
        )}
      </React.Fragment>
    );
  };

  if (watches === null) {
    return error ? (
      <p role="alert" className="text-sm text-red-700">{error}</p>
    ) : (
      <p className="text-sm text-ds-muted">Loading...</p>
    );
  }

  if (watches.length === 0 && goals.length === 0) {
    return (
      <div className="py-10 text-center">
        <p className="text-sm text-ds-muted">No watches yet. A watch checks your numbers on a schedule, or reacts to changes in the audit log, and tells you when a rule is true.</p>
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        <button type="button" className={`${btn} mt-4`} onClick={() => openAgent({ prompt: 'Watch ' })}>
          Create a watch in chat
        </button>
      </div>
    );
  }

  const goalIds = new Set(goals.map((g) => g.id));
  const others = watches.filter((w) => !w.goalId || !goalIds.has(w.goalId));

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1000px] text-left text-sm">
          <thead>
            <tr className="border-b border-ds-line text-xs uppercase tracking-wide text-ds-muted">
              <th className="py-2 pr-3 font-medium">Watch</th>
              <th className="py-2 pr-3 font-medium">Judged by</th>
              <th className="py-2 pr-3 font-medium">State</th>
              <th className="py-2 pr-3 font-medium">When</th>
              <th className="py-2 pr-3 font-medium">Next run</th>
              <th className="py-2 pr-3 font-medium">Last run</th>
              <th className="py-2 pr-3 font-medium">Notifies</th>
              <th className="py-2 pr-3 font-medium">Owner</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          {goals.length === 0 ? (
            <tbody>{watches.map(renderWatch)}</tbody>
          ) : (
            <>
              {goals.map((g) => {
                const own = watches.filter((w) => w.goalId === g.id);
                return (
                  <tbody key={g.id} aria-label={`Goal: ${g.text}`}>
                    <tr className="border-b border-ds-line bg-ds-bg align-top">
                      <td colSpan={9} className="px-3 py-3">
                        <div className="flex flex-wrap items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-ds-text">{g.text}</div>
                            <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-ds-muted">
                              <span>Owner: {g.ownerName ?? 'Unknown'}</span>
                              <span>Managed by the assistant</span>
                              {g.status === 'paused' && <span>Paused</span>}
                              <span className={g.reviewState === 'ok' ? '' : 'text-amber-700'}>{reviewStatus(g, timezone)}</span>
                            </div>
                            {g.lastReviewNote && <div className="mt-1 max-w-3xl line-clamp-3 text-xs text-ds-text" title={g.lastReviewNote}>{g.lastReviewNote}</div>}
                            <ScopedNotes scope={`goal:${g.id}`} label={g.text} />
                          </div>
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {g.conversationId && (
                              <button type="button" className={btn} onClick={() => openAgent({ conversationId: g.conversationId! })}>
                                Open conversation
                              </button>
                            )}
                            {g.canDelete && (
                              <button type="button" className={`${btn} text-red-700`} aria-label={`Delete goal ${g.text}`} disabled={busy === g.id} onClick={() => removeGoal(g, own.length)}>
                                Delete goal
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                    {own.length === 0 ? (
                      <tr className="border-b border-ds-line">
                        <td colSpan={9} className="px-3 py-2 text-xs text-ds-muted">No watches</td>
                      </tr>
                    ) : (
                      own.map(renderWatch)
                    )}
                  </tbody>
                );
              })}
              {others.length > 0 && (
                <tbody aria-label="Other watches">
                  <tr className="border-b border-ds-line bg-ds-bg">
                    <td colSpan={9} className="px-3 py-2 text-xs font-medium uppercase tracking-wide text-ds-muted">Other watches</td>
                  </tr>
                  {others.map(renderWatch)}
                </tbody>
              )}
            </>
          )}
        </table>
      </div>
    </div>
  );
}
