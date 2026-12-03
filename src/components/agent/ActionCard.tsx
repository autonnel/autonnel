import React from 'react';
import { Button } from '@/components/primitives';
import type { AgentActionView } from '@/lib/agent/types';
import { isSecretKey } from '@/lib/security/secret-key';

export const MASK = '••••';

export function maskArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskArgs);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, isSecretKey(k) ? MASK : maskArgs(v)]),
    );
  }
  return value;
}

function statusLine(action: AgentActionView): { text: string; tone: string } | null {
  if (action.autoApplied) {
    if (action.status === 'done' && action.suggested) return { text: 'Suggested: waiting for someone with Settings: Agent to accept it', tone: 'text-ds-muted' };
    if (action.status === 'done') return { text: 'Applied by the assistant', tone: 'text-ds-ok' };
    if (action.status === 'failed') return { text: action.error ? `Not applied: ${action.error}` : 'Not applied', tone: 'text-ds-bad' };
    if (action.status === 'running') return { text: 'Applying...', tone: 'text-ds-muted' };
  }
  switch (action.status) {
    case 'running':
      return { text: 'Running...', tone: 'text-ds-muted' };
    case 'done':
      return { text: 'Done', tone: 'text-ds-ok' };
    case 'failed':
      return { text: action.error ? `Failed: ${action.error}` : 'Failed', tone: 'text-ds-bad' };
    case 'cancelled':
      return { text: 'Cancelled', tone: 'text-ds-muted' };
    case 'expired':
      return { text: 'Expired', tone: 'text-ds-muted' };
    default:
      return null;
  }
}

const cellValue = (value: string | null) => (value === null || value === '' ? <span className="text-ds-faint">(empty)</span> : value);

interface ActionCardProps {
  action: AgentActionView;
  busy: boolean;
  onRun(): void;
  onCancel(): void;
}

export function ActionCard({ action, busy, onRun, onCancel }: ActionCardProps) {
  const changes = action.preview?.changes ?? [];
  const note = action.preview?.note;
  const showArgsOpen = changes.length === 0 && !note;
  const pending = action.status === 'pending';
  const status = statusLine(action);
  const titleId = `agent-action-${action.id}`;

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="my-2 rounded-lg border border-ds-line bg-ds-card px-3 py-2.5 text-[12.5px] text-ds-ink"
    >
      <div id={titleId} className="font-semibold text-[13px]">
        {action.title}
      </div>
      {changes.length > 0 && (
        <table className="mt-2 w-full table-fixed border-collapse text-[12px]">
          <thead>
            <tr className="text-left text-ds-muted">
              <th className="w-1/4 pb-1 pr-2 font-medium">Field</th>
              <th className="pb-1 pr-2 font-medium">Before</th>
              <th className="pb-1 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c, i) => (
              <tr key={`${c.field}-${i}`} className="border-t border-ds-line align-top">
                <td className="py-1 pr-2 font-medium break-words">{c.field}</td>
                <td className="py-1 pr-2 text-ds-slate break-words">{cellValue(c.before)}</td>
                <td className="py-1 break-words">{cellValue(c.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {note && <p className="mt-2 text-ds-slate">{note}</p>}
      <details open={showArgsOpen} className="mt-2">
        <summary className="cursor-pointer text-ds-muted">Arguments</summary>
        <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-ds-surface2 p-2 text-[11.5px] leading-snug whitespace-pre-wrap break-words">
          {JSON.stringify(maskArgs(action.args), null, 2)}
        </pre>
      </details>
      {pending && action.error && <p className="mt-2 text-ds-bad">{action.error}</p>}
      {pending ? (
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" variant={action.destructive ? 'danger' : 'default'} disabled={busy} onClick={onRun}>
            {action.destructive ? 'Run (deletes)' : 'Run'}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      ) : (
        status && (
          <div className="mt-2">
            {action.status === 'expired' && action.error && <p className="text-ds-bad">{action.error}</p>}
            <p className={`font-medium ${status.tone}`}>{status.text}</p>
          </div>
        )
      )}
    </div>
  );
}
