import React, { useRef, useState } from 'react';
import TagInput from '@/components/funnels/TagInput';

interface Props {
  orderId: string;
  initial: string[];
  suggestions: string[];
}

export default function OrderTagsEditor({ orderId, initial, suggestions }: Props) {
  const [tags, setTags] = useState(initial);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const confirmed = useRef(initial);
  const pending = useRef<string[] | null>(null);
  const inFlight = useRef(false);

  // One PUT at a time; edits made meanwhile collapse into the next PUT, so a late response can
  // never overwrite a newer list.
  const flush = async () => {
    if (inFlight.current || !pending.current) return;
    const next = pending.current;
    pending.current = null;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch(`/api/order/${encodeURIComponent(orderId)}/tags`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags: next }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; tags?: string[] };
      if (!res.ok) throw new Error(body.error || body.message || 'Could not save tags');
      confirmed.current = body.tags ?? next;
      if (!pending.current) setTags(confirmed.current);
    } catch (err) {
      pending.current = null;
      setTags(confirmed.current);
      setError(err instanceof Error ? err.message : 'Could not save tags');
    } finally {
      inFlight.current = false;
      setSaving(false);
      if (pending.current) void flush();
    }
  };

  const save = (next: string[]) => {
    setTags(next);
    setError('');
    pending.current = next;
    void flush();
  };

  return (
    <div className="flex flex-col gap-1.5" aria-busy={saving}>
      <TagInput value={tags} onChange={save} suggestions={suggestions} />
      {error && <div className="text-[12.5px] text-ds-bad">{error}</div>}
    </div>
  );
}
