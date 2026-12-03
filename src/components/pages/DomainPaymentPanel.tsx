import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard, Badge as DsBadge } from '@/components/primitives/ds';
import { FormInput, FormSelect, AlertBox } from '@/components/primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { DomainPaymentDto, DomainPaymentProviderDto } from '@/contracts/site-config';

export const NO_BINDING_BANNER = 'This domain cannot take payments until an account is bound.';

interface Props {
  view: DomainPaymentDto;
  /** SETTINGS_PAYMENT: change bindings. Without it the tab is read-only. */
  canEdit: boolean;
}

function bindingError(err: unknown, row: DomainPaymentProviderDto): string {
  if (!(err instanceof ApiCallError)) return err instanceof Error ? err.message : 'Save failed';
  if (err.status !== 422) return err.message;
  switch (err.message) {
    case 'MISSING_FIELD': {
      const field = row.bindingFields.find((f) => f.key === err.body.field);
      return `${field?.label ?? String(err.body.field ?? 'A field')} is required`;
    }
    case 'ACCOUNT_INACTIVE':
      return 'This account is inactive. Activate it on the Payment page first.';
    case 'ACCOUNT_NOT_FOUND':
      return 'This account no longer exists.';
    case 'PROVIDER_MISMATCH':
      return 'This account belongs to another provider.';
    default:
      return err.message;
  }
}

function fillEmpty(settings: Record<string, string>, prefill: Record<string, string>, keys: string[]): Record<string, string> {
  const out = { ...settings };
  for (const key of keys) if (!out[key] && prefill[key]) out[key] = prefill[key];
  return out;
}

function ProviderRow({
  domainId,
  row: initialRow,
  canEdit,
  onSaved,
}: {
  domainId: string;
  row: DomainPaymentProviderDto;
  canEdit: boolean;
  onSaved: (view: DomainPaymentDto) => void;
}) {
  const [row, setRow] = useState(initialRow);
  const [accountId, setAccountId] = useState(initialRow.binding?.accountId ?? '');
  const [settings, setSettings] = useState<Record<string, string>>(initialRow.binding?.settings ?? {});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const keys = row.bindingFields.map((f) => f.key);
  const missing = accountId !== '' && keys.some((k) => !settings[k]?.trim());
  const unchanged = accountId === '' && !row.binding;
  const selectId = `payment-account-${row.provider.toLowerCase()}`;

  const choose = (id: string) => {
    setAccountId(id);
    setSaved(false);
    const account = row.accounts.find((a) => a.id === id);
    if (account) setSettings((prev) => fillEmpty(prev, account.prefill, keys));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const view = await apiCall(
        'PUT /api/settings/domains/:id/payment',
        { provider: row.provider, accountId: accountId || null, settings: accountId ? settings : {} },
        { params: { id: domainId } },
      );
      const next = view.providers.find((p) => p.provider === row.provider);
      if (next) {
        setRow(next);
        setAccountId(next.binding?.accountId ?? '');
        setSettings(next.binding?.settings ?? {});
      }
      setSaved(true);
      onSaved(view);
    } catch (err) {
      setError(bindingError(err, row));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DsCard>
      <div className="flex items-center gap-2" data-testid={`payment-row-${row.provider}`}>
        <div className="text-[13.5px] font-semibold text-ds-ink">{row.displayName}</div>
        {row.binding ? (
          row.binding.accountActive ? <DsBadge tone="ok">Bound</DsBadge> : <DsBadge tone="warn">Account inactive</DsBadge>
        ) : (
          <DsBadge tone="muted">Not bound</DsBadge>
        )}
      </div>
      {row.binding && !row.binding.accountActive && (
        <div className="mt-3">
          <AlertBox type="warning">The bound account is inactive, so {row.displayName} does not take payments on this domain.</AlertBox>
        </div>
      )}
      {error && <div className="mt-3"><AlertBox type="error">{error}</AlertBox></div>}
      <div className="flex flex-col gap-3 mt-4">
        <FormSelect
          id={selectId}
          label="Account"
          value={accountId}
          disabled={!canEdit}
          onChange={(e) => choose(e.target.value)}
          hint={row.accounts.length === 0 ? `No active ${row.displayName} account. Add one on the Payment page.` : undefined}
        >
          <option value="">Not bound</option>
          {row.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.isActive ? a.name : `${a.name} (inactive)`}
            </option>
          ))}
        </FormSelect>
        {accountId !== '' &&
          row.bindingFields.map((f) => (
            <FormInput
              key={f.key}
              id={`${selectId}-${f.key}`}
              label={f.label}
              required
              disabled={!canEdit}
              value={settings[f.key] ?? ''}
              placeholder={f.placeholder}
              hint={f.hint}
              onChange={(e) => {
                setSaved(false);
                setSettings((prev) => ({ ...prev, [f.key]: e.target.value }));
              }}
            />
          ))}
      </div>
      {canEdit && (
        <div className="flex items-center gap-3 mt-5">
          <DsButton variant="primary" onClick={save} disabled={saving || missing || unchanged}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save
          </DsButton>
          {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
        </div>
      )}
    </DsCard>
  );
}

export default function DomainPaymentPanel({ view: initialView, canEdit }: Props) {
  const [view, setView] = useState(initialView);
  const nothingBound = view.providers.every((p) => !p.binding);

  return (
    <div className="flex flex-col gap-5 max-w-[720px]">
      {nothingBound && <AlertBox type="warning">{NO_BINDING_BANNER}</AlertBox>}
      {!canEdit && (
        <div className="text-[12.5px] text-ds-muted">You can view these bindings. Changing them requires the payment settings permission.</div>
      )}
      {view.providers.length === 0 && (
        <div className="text-[13px] text-ds-muted py-8 text-center">No payment providers registered.</div>
      )}
      {view.providers.map((p) => (
        <ProviderRow key={p.provider} domainId={view.domainId} row={p} canEdit={canEdit} onSaved={setView} />
      ))}
    </div>
  );
}
