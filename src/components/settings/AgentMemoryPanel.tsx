import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AlertBox } from '../primitives';
import { apiCall } from '@/lib/api/client';
import type { MemoryRevisionView } from '@/contracts/settings';
import CoreMemoryEditor from './CoreMemoryEditor';
import { GuidesTab, NotesTab, SuggestedTab } from './AgentMemoryNotes';

type Tab = 'core' | 'notes' | 'suggested' | 'guides';

export default function AgentMemoryPanel() {
  const [text, setText] = useState<string | null>(null);
  const [limit, setLimit] = useState(3000);
  const [revisions, setRevisions] = useState<MemoryRevisionView[]>([]);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('core');
  const [pending, setPending] = useState<number | null>(null);

  useEffect(() => {
    apiCall('GET /api/settings/agent-memory/suggestions', null)
      .then((res) => setPending(res.suggestions.length))
      .catch(() => setPending(null));
  }, []);

  const load = useCallback(async () => {
    try {
      const [core, history] = await Promise.all([
        apiCall('GET /api/settings/agent-memory/core', null),
        apiCall('GET /api/settings/agent-memory/revisions', null, { query: { target: 'core:store' } }),
      ]);
      setText(core.memory.text);
      setLimit(core.limit);
      setRevisions(history.revisions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load memory');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (text === null) return error ? <AlertBox type="error">{error}</AlertBox> : <Loader2 className="h-4 w-4 animate-spin" />;

  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12.5px] text-ds-muted">
        What the assistant knows about this store. It reads the store memory on every turn and updates it when someone
        tells it something lasting. Each person also has their own memory, at{' '}
        <a href="/account/assistant" className="underline">Assistant memory</a> in the user menu.
      </div>
      <div role="tablist" className="flex gap-1 border-b border-ds-line">
        {(
          [
            ['core', 'Core'],
            ['notes', 'Notes'],
            ['suggested', pending ? `Suggested (${pending})` : 'Suggested'],
            ['guides', 'Guides'],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-3 py-2 text-[13px] ${tab === key ? 'border-ds-ink font-medium text-ds-ink' : 'border-transparent text-ds-muted hover:text-ds-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'core' && (
        <CoreMemoryEditor
          label="Store memory"
          help="Store-wide facts and rules, read by everyone's assistant. Do not name single funnels or pages here."
          text={text}
          limit={limit}
          revisions={revisions}
          onSave={async (next) => {
            await apiCall('PUT /api/settings/agent-memory/core', { text: next });
            await load();
          }}
          onRestore={async (id) => {
            await apiCall('POST /api/settings/agent-memory/revisions/:id/restore', null, { params: { id } });
            await load();
          }}
        />
      )}
      {tab === 'notes' && <NotesTab />}
      {tab === 'suggested' && <SuggestedTab onCount={setPending} />}
      {tab === 'guides' && <GuidesTab />}
    </div>
  );
}
