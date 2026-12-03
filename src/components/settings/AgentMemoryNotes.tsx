import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton } from '../primitives/ds';
import { AlertBox, Input, dsSelectClass } from '../primitives';
import { apiCall } from '@/lib/api/client';
import type { NoteScope, NoteView } from '@/lib/agent/memory/notes';
import type { MemoryRevisionView } from '@/contracts/settings';

const SCOPE_LABEL: Record<NoteScope['type'], string> = { store: 'Store', goal: 'Goal', watch: 'Watch', funnel: 'Funnel', page: 'Page' };

export function scopeHref(scope: NoteScope): string | null {
  switch (scope.type) {
    case 'funnel':
      return `/funnel/${scope.id}`;
    case 'page':
      return `/page/${scope.id}`;
    case 'goal':
    case 'watch':
      return '/agent/watches';
    default:
      return null;
  }
}

const textareaClass =
  'w-full min-h-[240px] rounded-[7px] border border-ds-line bg-ds-card px-3 py-2 font-mono text-[12.5px] text-ds-ink focus:outline-none focus:ring-2 focus:ring-ds-ink/10';
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

function NoteEditor({ note, onClose }: { note: NoteView | null; onClose: (changed: boolean) => void }) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [summary, setSummary] = useState(note?.summary ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const [revisions, setRevisions] = useState<MemoryRevisionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!note) return;
    apiCall('GET /api/settings/agent-memory/revisions', null, { query: { target: `note:${note.id}` } })
      .then((res) => setRevisions(res.revisions))
      .catch(() => setRevisions([]));
  }, [note]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      onClose(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(() =>
      note
        ? apiCall('PUT /api/settings/agent-memory/notes/:id', { title, summary, body }, { params: { id: note.id } })
        : apiCall('POST /api/settings/agent-memory/notes', { title, summary, body, scope: { type: 'store' } }),
    );

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-ds-line p-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="note-title" className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">Title</label>
        <Input id="note-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="note-summary" className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">Summary (shown in the index)</label>
        <Input id="note-summary" value={summary} maxLength={160} onChange={(e) => setSummary(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="note-body" className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">Body (markdown)</label>
        <textarea id="note-body" className={textareaClass} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      {note?.stale && <div className="text-[12.5px] text-amber-700">Marked stale: {note.staleReason ?? 'it refers to something that changed'}. Saving the body clears this.</div>}
      {error && <AlertBox type="error">{error}</AlertBox>}
      <div className="flex gap-2">
        <DsButton variant="primary" onClick={() => void save()} disabled={busy || !title.trim()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Save
        </DsButton>
        <DsButton onClick={() => onClose(false)} disabled={busy}>Cancel</DsButton>
      </div>
      {revisions.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide">History</div>
          <ul className="divide-y divide-ds-line text-[12.5px]">
            {revisions.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">
                <span>
                  {r.authorKind === 'assistant' ? (r.authorName ? `Assistant, for ${r.authorName}` : 'Assistant') : r.authorName || 'A person'} · {when(r.createdAt)}
                  {r.reason && <span className="text-ds-muted"> · {r.reason}</span>}
                </span>
                <DsButton
                  onClick={() => void act(() => apiCall('POST /api/settings/agent-memory/revisions/:id/restore', null, { params: { id: r.id } }))}
                  disabled={busy}
                >
                  Restore
                </DsButton>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function NotesTab() {
  const [archived, setArchived] = useState(false);
  const [filter, setFilter] = useState<'all' | NoteScope['type']>('all');
  const [notes, setNotes] = useState<NoteView[] | null>(null);
  const [editing, setEditing] = useState<NoteView | 'new' | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiCall('GET /api/settings/agent-memory/notes', null, archived ? { query: { archived: '1' } } : undefined);
      setNotes(res.notes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load notes');
    }
  }, [archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleArchive = async (note: NoteView) => {
    setError('');
    try {
      if (note.archivedAt) await apiCall('PUT /api/settings/agent-memory/notes/:id', { archived: false }, { params: { id: note.id } });
      else await apiCall('DELETE /api/settings/agent-memory/notes/:id', null, { params: { id: note.id } });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  if (editing) {
    return (
      <NoteEditor
        note={editing === 'new' ? null : editing}
        onClose={(changed) => {
          setEditing(null);
          if (changed) void load();
        }}
      />
    );
  }

  const shown = (notes ?? []).filter((n) => filter === 'all' || n.scope.type === filter);

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[12.5px] text-ds-muted">
        Reference notes the assistant reads when it needs them. It sees a one-line index and opens a note with read_note. Notes
        about one funnel, page, goal or watch are only listed for people who can see it.
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Scope" className={`${dsSelectClass} max-w-[180px]`} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">All scopes</option>
          {Object.entries(SCOPE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ds-ink">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          Archived
        </label>
        <div className="flex-1" />
        <DsButton onClick={() => setEditing('new')}>New store note</DsButton>
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      {notes === null ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : shown.length === 0 ? (
        <div className="text-[12.5px] text-ds-muted">{archived ? 'No archived notes.' : 'No notes yet.'}</div>
      ) : (
        <table className="w-full text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-ds-line text-[11px] uppercase tracking-wide text-ds-muted">
              <th className="py-2 pr-3 font-medium">Title</th>
              <th className="py-2 pr-3 font-medium">Scope</th>
              <th className="py-2 pr-3 font-medium">Source</th>
              <th className="py-2 pr-3 font-medium">Last read</th>
              <th className="py-2 pr-3 font-medium">Stale</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {shown.map((n) => {
              const href = scopeHref(n.scope);
              return (
                <tr key={n.id} className="border-b border-ds-line align-top" aria-label={n.title}>
                  <td className="py-2 pr-3">
                    <button type="button" className="text-left font-medium text-ds-ink underline-offset-2 hover:underline" onClick={() => setEditing(n)}>
                      {n.title}
                    </button>
                    <div className="text-ds-muted">{n.summary}</div>
                  </td>
                  <td className="py-2 pr-3">{href ? <a href={href} className="underline">{SCOPE_LABEL[n.scope.type]}</a> : SCOPE_LABEL[n.scope.type]}</td>
                  <td className="py-2 pr-3">{n.source === 'assistant' ? 'Assistant' : 'Person'}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{when(n.lastReadAt)}</td>
                  <td className="py-2 pr-3">{n.stale ? <span className="text-amber-700" title={n.staleReason ?? ''}>Stale</span> : ''}</td>
                  <td className="py-2 text-right">
                    <DsButton onClick={() => void toggleArchive(n)} aria-label={`${n.archivedAt ? 'Unarchive' : 'Archive'} ${n.title}`}>
                      {n.archivedAt ? 'Unarchive' : 'Archive'}
                    </DsButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

type SuggestionWire = Awaited<ReturnType<typeof loadSuggestions>>[number];
const loadSuggestions = async () => (await apiCall('GET /api/settings/agent-memory/suggestions', null)).suggestions;

function describeOp(op: SuggestionWire['op']): { label: string; text: string } {
  switch (op.kind) {
    case 'core.replace':
      return { label: 'Replace store memory', text: op.text };
    case 'note.save':
      return { label: `New note: ${op.title}`, text: op.body };
    case 'note.update':
      return { label: 'Change a note', text: op.body ?? op.summary ?? op.title ?? '' };
    case 'note.archive':
      return { label: 'Archive a note', text: '' };
  }
}

export function SuggestedTab({ onCount }: { onCount: (n: number) => void }) {
  const [items, setItems] = useState<SuggestionWire[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const list = await loadSuggestions();
      setItems(list);
      onCount(list.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load suggestions');
    }
  }, [onCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, decision: 'accept' | 'dismiss') => {
    setBusy(id);
    setError('');
    try {
      await apiCall('POST /api/settings/agent-memory/suggestions/:id', { decision }, { params: { id } });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  if (items === null) return error ? <AlertBox type="error">{error}</AlertBox> : <Loader2 className="h-4 w-4 animate-spin" />;

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[12.5px] text-ds-muted">
        Changes to store memory asked for by people without Settings: Agent. Nothing changes until you accept.
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      {items.length === 0 ? (
        <div className="text-[12.5px] text-ds-muted">Nothing waiting.</div>
      ) : (
        <ul className="flex flex-col divide-y divide-ds-line">
          {items.map((s) => {
            const { label, text } = describeOp(s.op);
            return (
              <li key={s.id} className="flex items-start justify-between gap-4 py-3 text-[12.5px]">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="font-medium text-ds-ink">{label}</div>
                  <div className="text-ds-muted">
                    From {s.authorName ?? 'a person'} · {when(s.createdAt)}
                  </div>
                  {s.reason && <div className="text-ds-ink">{s.reason}</div>}
                  {text && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-ds-bg p-2 text-[12px]">{text}</pre>}
                </div>
                <div className="flex shrink-0 gap-2">
                  <DsButton variant="primary" onClick={() => void decide(s.id, 'accept')} disabled={busy !== null}>Accept</DsButton>
                  <DsButton onClick={() => void decide(s.id, 'dismiss')} disabled={busy !== null}>Dismiss</DsButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type GuideWire = { key: string; title: string; summary: string; body: string };

export function GuidesTab() {
  const [guides, setGuides] = useState<GuideWire[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiCall('GET /api/settings/agent-memory/guides', null)
      .then((res) => setGuides(res.guides))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load guides'));
  }, []);

  if (guides === null) return error ? <AlertBox type="error">{error}</AlertBox> : <Loader2 className="h-4 w-4 animate-spin" />;

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[12.5px] text-ds-muted">
        How the product works, written for the assistant and updated with each release. They cannot be edited here; add your
        store's own facts as notes.
      </div>
      <ul className="flex flex-col divide-y divide-ds-line text-[12.5px]">
        {guides.map((g) => (
          <li key={g.key} className="py-2">
            <details>
              <summary className="cursor-pointer">
                <span className="font-medium text-ds-ink">{g.title}</span>
                <span className="text-ds-muted"> · </span>
                <span className="text-ds-muted">{g.summary}</span>
              </summary>
              <pre className="mt-2 whitespace-pre-wrap rounded bg-ds-bg p-3 text-[12px] text-ds-ink">{g.body}</pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
