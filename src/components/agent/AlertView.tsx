import React, { useEffect } from 'react';
import { openAgent } from './open-agent';
import type { AlertSummary } from '@/lib/agent/watches/alert-conversation';

interface Props {
  conversationId: string;
  summary: AlertSummary;
  timezone: string;
}

const PROMPT = 'Why did this alert fire?';

function formatTime(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function AlertView({ conversationId, summary, timezone }: Props) {
  const ask = () => openAgent({ conversationId, prompt: PROMPT });
  const ai = summary.tier === 'B' || summary.tier === 'C';

  useEffect(() => {
    ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  return (
    <div className="max-w-2xl">
      <h1 className="text-[17px] font-semibold text-ds-ink break-words">{summary.watchName ?? 'Alert'}</h1>
      <p className="mt-1 text-[13px] text-ds-muted">
        <span className="font-medium text-ds-ink">{summary.outcome}</span> at {formatTime(summary.startedAt, timezone)}
      </p>
      {summary.deleted && <p className="mt-4 text-[13px] text-ds-slate">This watch was deleted.</p>}
      {summary.trigger && <p className="mt-4 text-[13px] text-ds-slate break-words">{summary.trigger}</p>}
      {summary.reading && (summary.tier === 'A' ? (
        <p className="mt-4 text-[13px] text-ds-slate">
          Rule: <code className="break-words">{summary.reading}</code>
        </p>
      ) : (
        <p className="mt-4 text-[13px] text-ds-slate break-words">{summary.reading}</p>
      ))}
      {ai && (summary.verdict !== null || summary.reason) && (
        <div className="mt-3 rounded-md border border-ds-line bg-ds-surface2 p-3 text-[13px] text-ds-ink">
          <p className="font-medium">AI verdict: {summary.verdict === null ? 'undecided' : summary.verdict ? 'alert' : 'no alert'}</p>
          {summary.reason && <p className="mt-1 break-words">{summary.reason}</p>}
        </div>
      )}
      {summary.events && (
        <div className="mt-3 rounded-md border border-ds-line bg-ds-surface2 p-3 text-[13px] text-ds-ink">
          <p className="font-medium">
            {summary.events.checked} {summary.events.checked === 1 ? 'change' : 'changes'} checked
            {summary.events.skipped ? `, ${summary.events.skipped} outside the owner's funnels skipped` : ''}
          </p>
          {summary.events.alerted.length > 0 && (
            <ul className="mt-2 space-y-1" aria-label="Changes that alerted">
              {summary.events.alerted.map((e) => (
                <li key={e.key} className="break-words">
                  <span className="text-ds-muted">{e.action}</span> {e.entityLabel ?? e.key}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!ai && !summary.events && summary.values != null && (
        <pre className="mt-3 overflow-x-auto rounded-md border border-ds-line bg-ds-surface2 p-3 text-[12px] text-ds-ink">
          {JSON.stringify(summary.values, null, 2)}
        </pre>
      )}
      {!summary.deleted && (
        <button
          type="button"
          onClick={ask}
          className="mt-5 inline-flex items-center rounded-md bg-ds-ink px-3 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
        >
          Ask about this alert
        </button>
      )}
    </div>
  );
}
