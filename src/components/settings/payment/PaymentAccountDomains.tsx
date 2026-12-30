import React, { useState } from 'react';
import { Button as DsButton } from '../../primitives/ds';
import { AlertBox, FormInput, FormSelect } from '../../primitives';
import { apiCall } from '@/lib/api/client';
import { bindingErrorMessage } from '@/lib/payments/binding-error';
import type { AccountDomainDto, DomainPaymentProviderDto } from '@/contracts/site-config';
import { domainPaymentHref } from './PaymentProvidersGrid';

type BindingFields = DomainPaymentProviderDto['bindingFields'];
type Settings = Record<string, string>;

interface Props {
  accountId: string;
  accountName: string;
  accountActive: boolean;
  provider: string;
  bindingFields: BindingFields;
  prefill: Settings;
  domains: AccountDomainDto[];
  canEdit: boolean;
  onChange: (update: (domains: AccountDomainDto[]) => AccountDomainDto[]) => void;
}

function trimmed(settings: Settings, fields: BindingFields): Settings {
  return Object.fromEntries(fields.map((f) => [f.key, settings[f.key]?.trim() ?? '']));
}

function isComplete(settings: Settings, fields: BindingFields): boolean {
  return fields.every((f) => settings[f.key]?.trim());
}

function BindingInputs({
  idPrefix,
  fields,
  settings,
  disabled,
  onChange,
}: {
  idPrefix: string;
  fields: BindingFields;
  settings: Settings;
  disabled: boolean;
  onChange: (settings: Settings) => void;
}) {
  return (
    <>
      {fields.map((f) => (
        <FormInput
          key={f.key}
          id={`${idPrefix}-${f.key}`}
          label={f.label}
          required
          disabled={disabled}
          value={settings[f.key] ?? ''}
          placeholder={f.placeholder}
          hint={f.hint}
          onChange={(e) => onChange({ ...settings, [f.key]: e.target.value })}
        />
      ))}
    </>
  );
}

export default function PaymentAccountDomains({
  accountId,
  accountName,
  accountActive,
  provider,
  bindingFields,
  prefill,
  domains,
  canEdit,
  onChange,
}: Props) {
  const [selectedId, setSelectedId] = useState('');
  const [newSettings, setNewSettings] = useState<Settings>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bound = domains.filter((d) => d.binding?.accountId === accountId);
  const available = domains.filter((d) => d.binding?.accountId !== accountId);
  const selected = available.find((d) => d.id === selectedId);

  const putBinding = async (domain: AccountDomainDto, settings: Settings | null): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await apiCall(
        'PUT /api/settings/domains/:id/payment',
        { provider, accountId: settings ? accountId : null, settings: settings ?? {} },
        { params: { id: domain.id } },
      );
      const binding = settings ? { accountId, accountName, settings } : null;
      onChange((prev) => prev.map((d) => (d.id === domain.id ? { ...d, binding } : d)));
      return true;
    } catch (err) {
      setError(`${domain.host}: ${bindingErrorMessage(err, bindingFields)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const select = (id: string) => {
    setSelectedId(id);
    setNewSettings(prefill);
    setError(null);
  };

  const bind = async () => {
    if (!selected) return;
    const current = selected.binding;
    if (
      current &&
      !window.confirm(
        `Replace ${current.accountName} with ${accountName} on ${selected.host}? New checkouts will use ${accountName}. Existing orders stay on their original account.`,
      )
    ) {
      return;
    }
    if (await putBinding(selected, trimmed(newSettings, bindingFields))) setSelectedId('');
  };

  const unbind = async (domain: AccountDomainDto) => {
    const consequence = domain.hasOtherActivePayment
      ? 'New checkouts there will no longer offer this account.'
      : `${domain.host} will not be able to take payments until another account is bound.`;
    if (!window.confirm(`Unbind ${accountName} from ${domain.host}? ${consequence}`)) return;
    await putBinding(domain, null);
  };

  return (
    <section id="domains" aria-label="Domains" className="flex flex-col gap-3 border-t border-ds-line pt-5 mt-2 scroll-mt-20">
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] font-medium text-ds-ink">Domains</span>
        <span className="text-[12.5px] text-ds-muted">
          Only these domains take payments through this account.{canEdit && ' Changes here save right away.'}
        </span>
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      {bound.length === 0 ? (
        <span className="text-[12.5px] text-ds-muted">Not bound to any domain.</span>
      ) : (
        <ul className="flex flex-col divide-y divide-ds-line border border-ds-line rounded-md">
          {bound.map((d) => (
            <BoundDomain
              key={d.id}
              domain={d}
              fields={bindingFields}
              canEdit={canEdit}
              canSave={canEdit && accountActive}
              busy={busy}
              onSave={(settings) => putBinding(d, settings)}
              onUnbind={() => unbind(d)}
            />
          ))}
        </ul>
      )}
      {canEdit && accountActive && available.length > 0 && (
        <div className="flex flex-col gap-3">
          <FormSelect id="account-add-domain" label="Add a domain" value={selected?.id ?? ''} disabled={busy} onChange={(e) => select(e.target.value)}>
            <option value="">Select a domain</option>
            {available.map((d) => (
              <option key={d.id} value={d.id}>
                {d.binding ? `${d.host} (uses ${d.binding.accountName})` : d.host}
              </option>
            ))}
          </FormSelect>
          {selected && (
            <>
              <BindingInputs idPrefix="account-new-domain" fields={bindingFields} settings={newSettings} disabled={busy} onChange={setNewSettings} />
              <div>
                <DsButton variant="default" onClick={bind} disabled={busy || !isComplete(newSettings, bindingFields)}>
                  Bind
                </DsButton>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function BoundDomain({
  domain,
  fields,
  canEdit,
  canSave,
  busy,
  onSave,
  onUnbind,
}: {
  domain: AccountDomainDto;
  fields: BindingFields;
  canEdit: boolean;
  canSave: boolean;
  busy: boolean;
  onSave: (settings: Settings) => Promise<boolean>;
  onUnbind: () => void;
}) {
  const stored = domain.binding?.settings ?? {};
  const [settings, setSettings] = useState<Settings>(stored);
  const [saved, setSaved] = useState(false);
  const next = trimmed(settings, fields);
  const changed = fields.some((f) => next[f.key] !== (stored[f.key] ?? ''));

  const save = async () => {
    if (!(await onSave(next))) return;
    setSettings(next);
    setSaved(true);
  };

  return (
    <li data-testid={`account-domain-${domain.id}`} className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <a href={domainPaymentHref(domain.id)} className="text-[13px] font-medium text-ds-accent hover:underline min-w-0 truncate">
          {domain.host}
        </a>
        <div className="ml-auto flex items-center gap-2">
          {saved && !changed && <span className="text-[12.5px] text-ds-okText">Saved</span>}
          {canSave && fields.length > 0 && (
            <DsButton variant="default" onClick={save} disabled={busy || !changed || !isComplete(settings, fields)} aria-label={`Save ${domain.host}`}>
              Save
            </DsButton>
          )}
          {canEdit && (
            <DsButton variant="default" onClick={onUnbind} disabled={busy} aria-label={`Unbind ${domain.host}`}>
              Unbind
            </DsButton>
          )}
        </div>
      </div>
      <BindingInputs
        idPrefix={`account-domain-${domain.id}`}
        fields={fields}
        settings={settings}
        disabled={!canSave || busy}
        onChange={(s) => {
          setSaved(false);
          setSettings(s);
        }}
      />
    </li>
  );
}
