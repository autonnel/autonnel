import React, { useState } from 'react';
import { Loader2, AlertTriangle } from 'lucide-react';
import { Button as DsButton, Card as DsCard } from '../primitives/ds';
import { AlertBox, Input, dsSelectClass } from '../primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { CurrencyWire, CurrencySettingsWire } from '@/contracts/settings';

interface Props {
  initial: CurrencyWire;
}

const labelClass = 'text-[11.5px] font-medium text-ds-muted uppercase tracking-wide';

export default function CurrencyPanel({ initial }: Props) {
  const [settings, setSettings] = useState<CurrencySettingsWire>(initial.settings);
  const [rows, setRows] = useState(initial.rows);
  const [drafts, setDrafts] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(initial.settings.manualRates).map(([k, v]) => [k, String(v)])),
  );
  const [savedReporting, setSavedReporting] = useState(initial.settings.reportingCurrency);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const codes = Intl.supportedValuesOf('currency');
  const reporting = settings.reportingCurrency;
  const manual = settings.mode === 'manual';
  const reportingChanged = reporting !== savedReporting;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const manualRates: Record<string, number> = {};
      if (manual) {
        for (const row of rows) {
          if (row.currency === reporting) continue;
          const raw = drafts[row.currency]?.trim();
          if (!raw) continue;
          const n = Number(raw);
          if (!Number.isFinite(n) || n <= 0) throw new Error(`Rate for ${row.currency} must be a positive number`);
          manualRates[row.currency] = n;
        }
      } else if (!reportingChanged) {
        Object.assign(manualRates, settings.manualRates);
      }
      const data = await apiCall('PUT /api/analytics/currency', { settings: { ...settings, manualRates } });
      setSettings(data.settings);
      setSavedReporting(data.settings.reportingCurrency);
      setDrafts(Object.fromEntries(Object.entries(data.settings.manualRates).map(([k, v]) => [k, String(v)])));
      setRows(data.rows);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const visibleRows = rows.filter((r) => r.currency !== reporting);

  return (
    <div className="flex flex-col gap-5">
      <div className="text-[12.5px] text-ds-muted">
        Ad spend and order revenue in different currencies are converted into the reporting currency for analytics.
        Automatic mode uses the daily European Central Bank reference rates; manual mode uses the rates you enter
        below. This does not change storefront prices or the checkout currency, which come from the e-commerce
        backend and each page&apos;s currency setting.
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}

      <DsCard>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5 max-w-[280px]">
            <label className={labelClass} htmlFor="reporting-currency">Reporting currency</label>
            <select
              id="reporting-currency"
              className={dsSelectClass}
              value={reporting}
              onChange={(e) => {
                setSettings({ ...settings, reportingCurrency: e.target.value });
                setDrafts({});
              }}
            >
              {codes.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className={labelClass}>Exchange rates</span>
            <div className="flex items-center gap-5 text-[13px]">
              {(['auto', 'manual'] as const).map((mode) => (
                <label key={mode} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="currency-mode"
                    checked={settings.mode === mode}
                    onChange={() => setSettings({ ...settings, mode })}
                  />
                  {mode === 'auto' ? 'Auto (ECB daily)' : 'Manual'}
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className={labelClass}>Currencies in use</span>
            {reportingChanged && (
              <div className="text-[12.5px] text-ds-muted">
                Rates are recalculated for {reporting} after you save{manual ? ', and manual rates must be re-entered' : ''}.
              </div>
            )}
            {visibleRows.length === 0 && (
              <div className="text-[12.5px] text-ds-muted">No orders or ad accounts use another currency yet.</div>
            )}
            {visibleRows.map((row) => {
              const stale = reportingChanged && !manual;
              const draft = drafts[row.currency] ?? '';
              const missing = !stale && (manual ? !(Number(draft) > 0) : row.rate === null);
              return (
                <div key={row.currency} className="flex items-center gap-3 text-[13px]" data-testid={`rate-row-${row.currency}`}>
                  <span className="w-[110px]">1 {row.currency} =</span>
                  {manual ? (
                    <Input
                      className="w-[140px]"
                      inputMode="decimal"
                      aria-label={`Rate for ${row.currency}`}
                      value={draft}
                      onChange={(e) => setDrafts({ ...drafts, [row.currency]: e.target.value })}
                    />
                  ) : (
                    <span className="w-[140px] tabular-nums">{stale || row.rate === null ? '-' : row.rate.toFixed(6)}</span>
                  )}
                  <span>{reporting}</span>
                  {!manual && !stale && row.date && <span className="text-ds-muted">as of {row.date}</span>}
                  {missing && (
                    <span className="flex items-center gap-1 text-ds-warnText">
                      <AlertTriangle className="h-3.5 w-3.5" /> No rate, amounts in {row.currency} are not converted
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-3 pt-2">
            <DsButton variant="primary" onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save
            </DsButton>
            {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
          </div>
        </div>
      </DsCard>
    </div>
  );
}
