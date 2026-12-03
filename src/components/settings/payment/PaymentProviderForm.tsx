import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Badge as DsBadge } from '../../primitives/ds';
import { FormInput, FormSelect, FormTextarea, AlertBox, Switch, Label } from '../../primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { PaymentFormFieldSpec, PaymentSettingToggleSpec } from '@/lib/adapters/payment/registry';
import { domainPaymentHref } from './PaymentProvidersGrid';

interface ExistingAccount {
  name: string;
  isActive: boolean;
  mode: string;
  values?: Record<string, string>;
  settings?: Record<string, unknown>;
  boundDomains: { id: string; host: string }[];
  legacySiteId?: string;
}

interface Props {
  accountId: string | null;
  providerId: string;
  displayName: string;
  formFields: PaymentFormFieldSpec[];
  settingsToggles: PaymentSettingToggleSpec[];
  modeless?: boolean;
  existing: ExistingAccount | null;
  canEdit: boolean;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiCallError || err instanceof Error ? err.message : fallback;
}

export default function PaymentProviderForm({
  accountId,
  providerId,
  displayName,
  formFields,
  settingsToggles,
  modeless = false,
  existing,
  canEdit,
}: Props) {
  const [name, setName] = useState<string>(existing?.name ?? '');
  const [mode, setMode] = useState<string>(existing?.mode || 'sandbox');
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(formFields.map((f) => [f.key, existing?.values?.[f.key] ?? ''])),
  );
  const [toggles, setToggles] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(settingsToggles.map((t) => [t.key, existing?.settings?.[t.key] === true])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slug = providerId.toLowerCase();
  const modeDetected = providerId === 'PAYPAL';
  const listHref = `/payment#${slug}`;
  const boundDomains = existing?.boundDomains ?? [];

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, fallback));
      setBusy(false);
    }
  };

  const handleSave = () =>
    run(async () => {
      const credentials: Record<string, string> = {};
      for (const field of formFields) {
        if (values[field.key]) credentials[field.key] = values[field.key];
      }
      // Keep settings this form does not edit (e.g. currency) instead of overwriting them.
      const { mode: _staleMode, ...kept } = existing?.settings ?? {};
      const settings = modeless ? { ...kept, ...toggles } : { ...kept, mode, ...toggles };
      if (accountId) {
        await apiCall('PATCH /api/settings/payment/accounts/:id', { name, credentials, settings }, { params: { id: accountId } });
      } else {
        await apiCall('POST /api/settings/payment/accounts', { provider: providerId, name, credentials, settings, isActive: true });
      }
      window.location.href = listHref;
    }, 'Save failed');

  const handleToggleActive = () =>
    run(async () => {
      if (!accountId || !existing) return;
      await apiCall('PATCH /api/settings/payment/accounts/:id', { isActive: !existing.isActive }, { params: { id: accountId } });
      window.location.reload();
    }, 'Update failed');

  const handleDelete = () => {
    if (!accountId || !window.confirm(`Delete the ${displayName} account "${existing?.name ?? ''}"?`)) return;
    return run(async () => {
      await apiCall('DELETE /api/settings/payment/accounts/:id', null, { params: { id: accountId } });
      window.location.href = listHref;
    }, 'Delete failed');
  };

  return (
    <div className="flex flex-col gap-4">
      {error && <AlertBox type="error">{error}</AlertBox>}
      {!canEdit && <AlertBox type="info">Read only: your role can view payment accounts but not change them.</AlertBox>}
      {existing && !existing.isActive && (
        <AlertBox type="warning">
          This account is inactive: it cannot be bound to domains or used for new checkouts. Refunds and reconciliation of its
          existing payments keep working.
        </AlertBox>
      )}

      <FormInput
        label="Account name"
        value={name}
        disabled={!canEdit}
        placeholder={`e.g. ${displayName} main`}
        hint="Unique across all payment accounts. Shown when binding the account to a domain."
        onChange={(e) => setName(e.target.value)}
      />

      {modeless ? null : modeDetected ? (
        <FormInput
          label="Mode"
          value={existing ? (existing.mode === 'live' ? 'Live' : 'Sandbox') : 'Detected on save'}
          readOnly
          disabled
          hint="Set automatically: saving checks the Client ID and Secret against PayPal live and sandbox."
        />
      ) : (
        <FormSelect label="Mode" value={mode} disabled={!canEdit} onChange={(e) => setMode(e.target.value)}>
          <option value="sandbox">Sandbox / Test</option>
          <option value="live">Live</option>
        </FormSelect>
      )}

      {formFields.map((field) =>
        field.type === 'textarea' ? (
          <FormTextarea
            key={field.key}
            label={field.label}
            value={values[field.key]}
            rows={6}
            disabled={!canEdit}
            placeholder={field.placeholder || (existing ? 'Leave blank to keep' : '')}
            hint={field.hint}
            onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
          />
        ) : (
          <FormInput
            key={field.key}
            label={field.label}
            type={field.type}
            disabled={!canEdit}
            value={values[field.key]}
            placeholder={field.placeholder || (existing ? 'Leave blank to keep' : '')}
            hint={field.hint}
            onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
          />
        ),
      )}

      {existing?.legacySiteId && (
        <FormInput
          label="Legacy Site ID (old orders only)"
          value={existing.legacySiteId}
          readOnly
          disabled
          hint="Kept for refunds and reconciliation of payments made before domain binding. New checkouts use the Site ID set on each domain's Payment tab."
        />
      )}

      {settingsToggles.map((toggle) => (
        <div key={toggle.key} className="flex items-start gap-3">
          <Switch
            id={`toggle-${toggle.key}`}
            checked={toggles[toggle.key]}
            disabled={!canEdit}
            onCheckedChange={(checked) => setToggles({ ...toggles, [toggle.key]: checked })}
          />
          <div className="flex flex-col gap-0.5">
            <Label htmlFor={`toggle-${toggle.key}`}>{toggle.label}</Label>
            {toggle.hint && <span className="text-[12px] text-ds-muted">{toggle.hint}</span>}
          </div>
        </div>
      ))}

      {existing && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-ds-ink">Domains</span>
          {boundDomains.length === 0 ? (
            <span className="text-[12.5px] text-ds-muted">
              Not bound to any domain. Bind it on a domain's Payment tab (Pages, Domains).
            </span>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {boundDomains.map((d) => (
                <li key={d.id}>
                  <a href={domainPaymentHref(d.id)} className="no-underline">
                    <DsBadge>{d.host}</DsBadge>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 pt-2">
        {canEdit && (
          <DsButton variant="primary" onClick={handleSave} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {accountId ? 'Save' : 'Create account'}
          </DsButton>
        )}
        <a href={listHref} className="text-[13px] text-ds-muted hover:text-ds-ink">
          {canEdit ? 'Cancel' : 'Back'}
        </a>
        {canEdit && accountId && existing && (
          <div className="ml-auto flex items-center gap-2">
            <DsButton variant="default" onClick={handleToggleActive} disabled={busy}>
              {existing.isActive ? 'Deactivate' : 'Activate'}
            </DsButton>
            <DsButton
              variant="default"
              onClick={handleDelete}
              disabled={busy || boundDomains.length > 0}
              title={boundDomains.length > 0 ? 'Unbind the account from every domain first, or deactivate it' : undefined}
            >
              Delete
            </DsButton>
          </div>
        )}
      </div>
      {canEdit && accountId && boundDomains.length > 0 && (
        <p className="text-[12px] text-ds-muted -mt-2 text-right">
          Delete is unavailable while the account is bound to a domain. Deactivate it instead, or unbind it first.
        </p>
      )}
    </div>
  );
}
