import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard } from '../primitives/ds';
import { AlertBox, dsSelectClass } from '../primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { AgentSettingsWire, AgentUsageTotals } from '@/contracts/settings';

interface Props {
  initial?: AgentSettingsWire;
}

const SOURCE_LABEL = { tenant: 'this setting', platform: 'platform default', default: 'default text model' } as const;

const RENDER_BACKEND_LABEL = { binding: 'Workers binding', api: 'API key', none: 'Not available' } as const;

function usageLine(u: AgentUsageTotals): string {
  return `${u.turns.toLocaleString('en-US')} turns, ${u.tokensIn.toLocaleString('en-US')} tokens in, ${u.tokensOut.toLocaleString('en-US')} tokens out`;
}

export default function AgentSettingsPanel({ initial }: Props) {
  const [data, setData] = useState<AgentSettingsWire | null>(initial ?? null);
  const [model, setModel] = useState(initial?.model ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotated, setRotated] = useState(false);

  useEffect(() => {
    if (initial) return;
    apiCall('GET /api/settings/agent', null)
      .then((d) => {
        setData(d);
        setModel(d.model ?? '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load'));
  }, [initial]);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const next = await apiCall('PUT /api/settings/agent', { model: model || null });
      setData(next);
      setModel(next.model ?? '');
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRotate = async () => {
    if (!window.confirm('Rotate the probe key? Probe requests signed with the old key stop working at once.')) return;
    setRotating(true);
    setRotated(false);
    setError(null);
    try {
      await apiCall('POST /api/settings/agent/probe-secret', null);
      setRotated(true);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Rotate failed');
    } finally {
      setRotating(false);
    }
  };

  if (!data) return error ? <AlertBox type="error">{error}</AlertBox> : <Loader2 className="h-4 w-4 animate-spin" />;

  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12.5px] text-ds-muted">
        The model behind the dashboard assistant. Choose a text model from Settings, LLM, or leave the default.
        Saving tests the model with one tool call (this can take up to a minute); a model that does not call the tool
        is not saved.{' '}
        <a href="/settings/llm" className="underline">Add models in Settings, LLM</a>. What the assistant remembers
        about this store is in <a href="/settings/agent-memory" className="underline">Memory</a>.
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      <DsCard>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5 max-w-[320px]">
            <label className="text-[11.5px] font-medium text-ds-muted uppercase tracking-wide" htmlFor="agent-model">
              Model
            </label>
            <select id="agent-model" className={dsSelectClass} value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="">Default text model</option>
              {data.textModels.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.toolCheck === 'failed' ? `${m.name} (failed the tool check)` : m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="text-[12.5px] text-ds-ink" data-testid="effective">
            {data.effective
              ? `Currently using ${data.effective.name} (${SOURCE_LABEL[data.effective.source]})`
              : 'No text model is configured'}
            {data.effective && !data.effective.toolCalling && (
              <span className="text-ds-warnText"> This model has not passed the tool check, so the assistant is off. Save a model to test it.</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <DsButton variant="primary" onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? 'Testing...' : 'Save'}
            </DsButton>
            {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
          </div>
        </div>
      </DsCard>
      <DsCard>
        <div className="flex flex-col gap-1 text-[12.5px] text-ds-ink">
          <div data-testid="usage-today">Today: {usageLine(data.usage.today)}</div>
          <div data-testid="usage-month">This month: {usageLine(data.usage.month)}</div>
          {data.allowance && (
            <div data-testid="usage-allowance">
              Daily allowance: {data.allowance.usedToday.toLocaleString('en-US')} of {data.allowance.dailyTokens.toLocaleString('en-US')} tokens used
            </div>
          )}
        </div>
      </DsCard>
      <DsCard>
        <div className="flex flex-col gap-3">
          <div className="text-[12.5px] text-ds-muted">
            The assistant signs its storefront checks with a private probe key, so they skip tracking and can see what a
            blocked visitor sees. Rotate it if you think it leaked.
          </div>
          <div className="flex items-center gap-3">
            <DsButton onClick={handleRotate} disabled={rotating}>
              {rotating && <Loader2 className="h-4 w-4 animate-spin" />}
              Rotate probe key
            </DsButton>
            {rotated && <span className="text-[12.5px] text-ds-okText">Probe key rotated</span>}
          </div>
        </div>
      </DsCard>
      <DsCard>
        <div className="flex flex-col gap-1.5 text-[12.5px]">
          <div className="text-ds-ink" data-testid="render-backend">
            Page rendering (render_page): {RENDER_BACKEND_LABEL[data.renderBackend ?? 'none']}
          </div>
          <div className="text-ds-muted">
            Uses the Workers Browser Rendering binding when the deployment has one, otherwise the Browser Rendering API key.
            The API key mode does not report console errors or failed requests.{' '}
            <a href="/settings/integrations" className="underline">Set the API key in Settings, Integrations</a>.
          </div>
        </div>
      </DsCard>
    </div>
  );
}
