import { useMemo, useState } from 'react';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { AgentAccessWire, AgentToolInfo } from '@/contracts/settings';
import { Input, Switch, Textarea } from '@/components/primitives';

interface AgentAccessPanelProps {
  initial: AgentAccessWire;
  onSaved?: () => void;
}

const INSTRUCTIONS_MAX = 8000;
const NOTE_MAX = 2000;

const cardClass = 'mt-6 px-4 py-3 bg-ds-surface2 border border-ds-line rounded-[8px]';
const textareaClass =
  'w-full px-3 py-2 bg-ds-card border border-ds-line rounded text-[12.5px] text-ds-ink resize-y';

function groupTools(tools: AgentToolInfo[]): Array<{ group: string; tools: AgentToolInfo[] }> {
  const groups: Array<{ group: string; tools: AgentToolInfo[] }> = [];
  for (const tool of tools) {
    const last = groups[groups.length - 1];
    if (last && last.group === tool.group) last.tools.push(tool);
    else groups.push({ group: tool.group, tools: [tool] });
  }
  return groups;
}

export default function AgentAccessPanel({ initial, onSaved = () => window.location.reload() }: AgentAccessPanelProps) {
  const [mcpEnabled, setMcpEnabled] = useState(initial.mcpEnabled);
  const [restEnabled, setRestEnabled] = useState(initial.restEnabled);
  const [instructions, setInstructions] = useState(initial.instructions);
  const [notes, setNotes] = useState<Record<string, string>>(initial.toolNotes);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return groupTools(q ? initial.tools.filter((t) => t.name.toLowerCase().includes(q)) : initial.tools);
  }, [filter, initial.tools]);

  async function save() {
    setSaving(true);
    setError(null);
    const toolNotes = Object.fromEntries(Object.entries(notes).filter(([, v]) => v.trim()));
    try {
      await apiCall('PUT /api/settings/agent-access', { mcpEnabled, restEnabled, instructions, toolNotes });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className={cardClass}>
        <div className="text-[13px] font-semibold text-ds-ink mb-1">Access</div>
        <p className="text-[12.5px] text-ds-muted mb-3">
          Applies to every key. A disabled channel answers 403 and points agents to the other one. At least one stays on.
        </p>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-3 text-[13px] text-ds-ink">
            <Switch
              checked={mcpEnabled}
              disabled={mcpEnabled && !restEnabled}
              onCheckedChange={setMcpEnabled}
              aria-label="MCP (/api/mcp)"
            />
            MCP <code className="font-ds-mono text-[12px] text-ds-slate">/api/mcp</code>
          </label>
          <label className="flex items-center gap-3 text-[13px] text-ds-ink">
            <Switch
              checked={restEnabled}
              disabled={restEnabled && !mcpEnabled}
              onCheckedChange={setRestEnabled}
              aria-label="REST API (/api/v1.1)"
            />
            REST API <code className="font-ds-mono text-[12px] text-ds-slate">/api/v1.1</code>
          </label>
        </div>
        <p className="mt-2 text-[12px] text-ds-muted">File upload (/api/v1.1/media/upload) stays available either way.</p>
      </div>

      <div className={cardClass}>
        <div className="text-[13px] font-semibold text-ds-ink mb-1">Agent instructions</div>
        <p className="text-[12.5px] text-ds-muted mb-2">
          Agents read the general instructions when they connect over MCP and from GET /api/v1.1/tools. A tool note is
          appended to that tool's built-in description.
        </p>
        <Textarea
          aria-label="General instructions"
          value={instructions}
          maxLength={INSTRUCTIONS_MAX}
          rows={6}
          onChange={(e) => setInstructions(e.target.value)}
          className={textareaClass}
        />
        <div className="text-right text-[11.5px] text-ds-muted tabular">
          {instructions.length}/{INSTRUCTIONS_MAX}
        </div>

        <div className="mt-3 mb-2 flex items-center justify-between gap-3">
          <div className="text-[12.5px] font-medium text-ds-ink">Tool notes</div>
          <Input
            aria-label="Filter tools"
            placeholder="Filter by tool name"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="w-[220px] h-8"
          />
        </div>

        {groups.map((g) => (
          <div key={g.group} className="mb-3">
            <div className="text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted mb-1">{g.group}</div>
            {g.tools.map((t) => (
              <div key={t.name} className="py-2 border-b border-ds-line last:border-b-0">
                <div className="flex items-center gap-2">
                  <code className="font-ds-mono text-[12.5px] text-ds-ink">{t.name}</code>
                  {notes[t.name]?.trim() && (
                    <span
                      data-testid={`note-marker-${t.name}`}
                      className="px-1.5 py-0.5 rounded text-[11px] bg-ds-okBg border border-ds-okBorder text-ds-okText"
                    >
                      note
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setExpanded(expanded === t.name ? null : t.name)}
                    className="ml-auto text-[12px] text-ds-slate hover:text-ds-ink"
                  >
                    {expanded === t.name ? 'Hide description' : 'Show description'}
                  </button>
                </div>
                {expanded === t.name && (
                  <p className="mt-1 text-[12px] text-ds-muted whitespace-pre-wrap">{t.description}</p>
                )}
                <Textarea
                  aria-label={`Note for ${t.name}`}
                  value={notes[t.name] ?? ''}
                  maxLength={NOTE_MAX}
                  rows={2}
                  placeholder="Extra instructions for this tool"
                  onChange={(e) => setNotes((prev) => ({ ...prev, [t.name]: e.target.value }))}
                  className={`mt-1 ${textareaClass}`}
                />
              </div>
            ))}
          </div>
        ))}

        {error && (
          <div className="mb-2 px-3 py-2 rounded-[7px] bg-ds-badBg border border-ds-badBorder text-[12.5px] text-ds-badText">
            {error}
          </div>
        )}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
