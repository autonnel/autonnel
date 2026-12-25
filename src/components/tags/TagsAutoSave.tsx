import React, { useRef, useState } from 'react';
import { changedAttributes, type Attributes, type TagEntity, type TagKeyInfo, type TagOptionGroup } from '@/lib/tags/filter';
import AttributesEditor from './AttributesEditor';

interface Props {
  // PUT { attributes } here returns the stored { attributes }.
  url: string;
  entity: TagEntity;
  keys: TagKeyInfo[];
  groups: TagOptionGroup[];
  initial: Attributes;
}

export default function TagsAutoSave({ url, entity, keys, groups, initial }: Props) {
  const [attributes, setAttributes] = useState(initial);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const confirmed = useRef(initial);
  const pending = useRef<Attributes | null>(null);
  const inFlight = useRef(false);

  // One PUT at a time; edits made meanwhile collapse into the next PUT, so a late response can
  // never overwrite a newer list.
  const flush = async () => {
    if (inFlight.current || !pending.current) return;
    const patch = changedAttributes(confirmed.current, pending.current);
    pending.current = null;
    if (Object.keys(patch).length === 0) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attributes: patch }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; attributes?: Attributes };
      if (!res.ok) throw new Error(body.error || body.message || 'Could not save tags');
      confirmed.current = body.attributes ?? { ...confirmed.current, ...patch };
      if (!pending.current) setAttributes(confirmed.current);
    } catch (err) {
      pending.current = null;
      setAttributes(confirmed.current);
      setError(err instanceof Error ? err.message : 'Could not save tags');
    } finally {
      inFlight.current = false;
      setSaving(false);
      if (pending.current) void flush();
    }
  };

  const save = (next: Attributes) => {
    setAttributes(next);
    setError('');
    pending.current = next;
    void flush();
  };

  return (
    <div className="flex flex-col gap-1.5" aria-busy={saving}>
      <AttributesEditor entity={entity} keys={keys} groups={groups} value={attributes} onChange={save} />
      {error && <div className="text-[12.5px] text-ds-bad">{error}</div>}
    </div>
  );
}
