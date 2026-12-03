import React, { useEffect, useState } from 'react';

type ScopedNote = { id: string; title: string; summary: string; body: string };

// Notes the assistant keeps for one goal or watch; shown only when there are some and the viewer may read them.
export default function ScopedNotes({ scope, label }: { scope: string; label: string }) {
  const [notes, setNotes] = useState<ScopedNote[]>([]);

  useEffect(() => {
    let live = true;
    fetch(`/api/settings/agent-memory/notes?scope=${encodeURIComponent(scope)}`)
      .then(async (res) => (res.ok ? ((await res.json()) as { notes?: ScopedNote[] }).notes ?? [] : []))
      .then((list) => live && setNotes(list))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [scope]);

  if (notes.length === 0) return null;
  return (
    <div role="region" aria-label={`Notes for ${label}`} className="mt-2 text-xs">
      <div className="font-medium uppercase tracking-wide text-ds-muted">Notes</div>
      <ul className="mt-1 space-y-1">
        {notes.map((n) => (
          <li key={n.id}>
            <details>
              <summary className="cursor-pointer">
                <span className="font-medium text-ds-text">{n.title}</span>
                {n.summary && <span className="text-ds-muted"> · {n.summary}</span>}
              </summary>
              <pre className="mt-1 max-w-3xl whitespace-pre-wrap rounded bg-ds-card p-2 text-[12px] text-ds-text">{n.body}</pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
