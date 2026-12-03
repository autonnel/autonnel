import React, { useEffect, useState } from 'react';

interface Props {
  suggestions: string[];
  onDone?: () => void;
}

interface BulkResult {
  updated: string[];
  skipped: Array<{ id: string; reason: 'TOO_MANY_TAGS' | 'NOT_FOUND' }>;
}

const SELECTOR = 'input[data-order-select]';

function checkedIds(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>(SELECTOR)].filter((el) => el.checked).map((el) => el.value);
}

export function bulkSummary(result: BulkResult): string {
  const parts = [`${result.updated.length} updated`];
  const tooMany = result.skipped.filter((s) => s.reason === 'TOO_MANY_TAGS').length;
  const missing = result.skipped.length - tooMany;
  if (tooMany) parts.push(`${tooMany} skipped (too many tags)`);
  if (missing) parts.push(`${missing} not found`);
  return parts.join(', ');
}

export default function OrderBulkTags({ suggestions, onDone = () => window.location.reload() }: Props) {
  const [ids, setIds] = useState<string[]>([]);
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const sync = () => setIds(checkedIds());
    sync();
    document.addEventListener('change', sync);
    return () => document.removeEventListener('change', sync);
  }, []);

  if (ids.length === 0 && !message) return null;

  const run = async (mode: 'add' | 'remove') => {
    const value = tag.trim();
    if (!value) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await fetch('/api/order/tags/bulk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds: ids, [mode]: [value] }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; tags?: string[] };
      if (!res.ok) throw new Error(body?.error || body?.message || 'Could not update tags');
      setMessage(bulkSummary(body as unknown as BulkResult));
      setTimeout(onDone, 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update tags');
    } finally {
      setBusy(false);
    }
  };

  const button =
    'inline-flex h-8 items-center justify-center rounded-[7px] border border-ds-line bg-ds-card px-3 text-[13px] font-medium text-ds-ink hover:bg-ds-surface2 disabled:opacity-50';

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-ds-line bg-ds-surface2 px-4 py-2 text-[13px]">
      <span className="font-medium text-ds-ink">{ids.length} selected</span>
      <input
        aria-label="Tag"
        list="order-bulk-tag-suggestions"
        value={tag}
        maxLength={32}
        placeholder="Tag"
        className="h-8 w-[180px] rounded-[7px] border border-ds-line bg-ds-card px-2 text-[13px] outline-none focus:border-ds-ink"
        onChange={(e) => setTag(e.target.value)}
      />
      <datalist id="order-bulk-tag-suggestions">
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <button type="button" className={button} disabled={busy || !tag.trim()} onClick={() => run('add')}>
        Add tag
      </button>
      <button type="button" className={button} disabled={busy || !tag.trim()} onClick={() => run('remove')}>
        Remove tag
      </button>
      {message && <span className="text-ds-muted">{message}</span>}
      {error && <span className="text-ds-bad">{error}</span>}
    </div>
  );
}
