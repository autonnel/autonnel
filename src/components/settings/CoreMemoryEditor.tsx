import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard } from '../primitives/ds';
import { AlertBox } from '../primitives';
import type { MemoryRevisionView } from '@/contracts/settings';

const textareaClass =
  'w-full min-h-[180px] rounded-[7px] border border-ds-line bg-ds-card px-3 py-2 text-[13px] text-ds-ink focus:outline-none focus:ring-2 focus:ring-ds-ink/10';

function author(revision: MemoryRevisionView): string {
  if (revision.authorKind === 'assistant') return revision.authorName ? `Assistant, for ${revision.authorName}` : 'Assistant';
  return revision.authorName || 'A person';
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export default function CoreMemoryEditor(props: {
  label: string;
  help: React.ReactNode;
  text: string;
  limit: number;
  revisions: MemoryRevisionView[];
  onSave: (text: string) => Promise<void>;
  onRestore: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState(props.text);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => setText(props.text), [props.text]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError('');
    setSaved(false);
    try {
      await action();
      if (key === 'save') setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const over = text.length > props.limit;

  return (
    <div className="flex flex-col gap-4">
      <DsCard>
        <div className="flex flex-col gap-2">
          <label htmlFor="core-memory" className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">
            {props.label}
          </label>
          <div className="text-[12.5px] text-ds-muted">{props.help}</div>
          <textarea id="core-memory" className={textareaClass} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex items-center gap-3">
            <DsButton variant="primary" onClick={() => void run('save', () => props.onSave(text))} disabled={busy !== null || over}>
              {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
              Save
            </DsButton>
            <span data-testid="memory-counter" className={`text-[12px] ${over ? 'text-[#B91C1C]' : 'text-ds-muted'}`}>
              {text.length} / {props.limit}
            </span>
            {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
          </div>
          {error && <AlertBox type="error">{error}</AlertBox>}
        </div>
      </DsCard>
      <DsCard>
        <div className="flex flex-col gap-2">
          <div className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">History</div>
          {props.revisions.length === 0 ? (
            <div className="text-[12.5px] text-ds-muted">No changes yet.</div>
          ) : (
            <ul className="flex flex-col divide-y divide-ds-line">
              {props.revisions.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-4 py-2 text-[12.5px]">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="text-ds-ink">
                      <span>{author(r)}</span>
                      <span className="text-ds-muted"> · {when(r.createdAt)}</span>
                    </div>
                    {r.reason && <div className="text-ds-muted">{r.reason}</div>}
                    <details>
                      <summary className="cursor-pointer text-ds-muted">Show change</summary>
                      <div className="mt-1 grid grid-cols-2 gap-2">
                        <pre className="whitespace-pre-wrap rounded bg-[#FEF2F2] p-2 text-[12px]">{r.before || '(empty)'}</pre>
                        <pre className="whitespace-pre-wrap rounded bg-[#F0FDF4] p-2 text-[12px]">{r.after || '(empty)'}</pre>
                      </div>
                    </details>
                  </div>
                  <DsButton onClick={() => void run(r.id, () => props.onRestore(r.id))} disabled={busy !== null}>
                    {busy === r.id && <Loader2 className="h-4 w-4 animate-spin" />}
                    Restore
                  </DsButton>
                </li>
              ))}
            </ul>
          )}
          <div className="text-[12px] text-ds-muted">Restore puts back the text from before that change, as a new change.</div>
        </div>
      </DsCard>
    </div>
  );
}
