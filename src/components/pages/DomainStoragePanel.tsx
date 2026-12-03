import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard } from '@/components/primitives/ds';
import { FormInput, AlertBox, Switch } from '@/components/primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import { getSiteStaticUrl } from '@/lib/static-url';
import type { DomainDto, DomainStoragePutInput, DomainStorageDto } from '@/contracts/site-config';
import S3StorageFields, { EMPTY_S3_FIELDS, KEEP_SECRET_SENTINEL, type S3StorageFieldValues } from '@/components/settings/S3StorageFields';

export interface DomainStorageForm {
  staticSubdomain: string;
  useOwnStorage: boolean;
  fields: S3StorageFieldValues;
}

export function toStorageForm(storage: DomainStorageDto | null, staticSubdomain: string | null): DomainStorageForm {
  return {
    staticSubdomain: staticSubdomain ?? '',
    useOwnStorage: Boolean(storage),
    fields: storage ? { ...EMPTY_S3_FIELDS, ...storage, secretAccessKey: '' } : EMPTY_S3_FIELDS,
  };
}

// A blank secret field sends the masked stored secret back; the server keeps the stored value for `****`.
export function buildDomainStorageInput(form: DomainStorageForm, storedSecret: string | null | undefined): DomainStoragePutInput {
  const staticSubdomain = form.staticSubdomain.trim() || null;
  if (!form.useOwnStorage) return { staticSubdomain, storage: null };
  const keep = storedSecret ? (storedSecret.includes(KEEP_SECRET_SENTINEL) ? storedSecret : KEEP_SECRET_SENTINEL) : '';
  return { staticSubdomain, storage: { ...form.fields, secretAccessKey: form.fields.secretAccessKey || keep } };
}

export function effectiveStaticBase(staticSubdomain: string, globalStaticSubdomain: string | null, host: string): string {
  return getSiteStaticUrl(staticSubdomain.trim() || globalStaticSubdomain || null, host);
}

interface DomainStoragePanelProps {
  domain: DomainDto;
  /** Global `cdn.default_url`; null means the built-in `static` label. */
  globalStaticSubdomain: string | null;
  onSaved?: (domain: DomainDto) => void;
}

export default function DomainStoragePanel({ domain: initialDomain, globalStaticSubdomain, onSaved }: DomainStoragePanelProps) {
  const [domain, setDomain] = useState<DomainDto>(initialDomain);
  const [form, setForm] = useState<DomainStorageForm>(() => toStorageForm(initialDomain.storage, initialDomain.staticSubdomain));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storedSecret = domain.storage?.secretAccessKey || null;
  const base = effectiveStaticBase(form.staticSubdomain, globalStaticSubdomain, domain.domain);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const next = await apiCall('PUT /api/settings/domains/:id/storage', buildDomainStorageInput(form, storedSecret), { params: { id: domain.id } });
      setDomain(next);
      setForm(toStorageForm(next.storage, next.staticSubdomain));
      setSaved(true);
      onSaved?.(next);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DsCard>
      <div className="text-[12.5px] text-ds-muted mb-4">
        Uploads for pages whose default domain is this one use these settings. Without separate storage, they go to the
        storage set in Settings &gt; Storage and are served from this domain's static subdomain.
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      <div className="flex flex-col gap-4">
        <FormInput
          label="Static subdomain"
          value={form.staticSubdomain}
          onChange={(e) => setForm({ ...form, staticSubdomain: e.target.value })}
          placeholder={globalStaticSubdomain || 'static'}
          hint={base || undefined}
        />
        <label className="flex items-start gap-2 cursor-pointer">
          <Switch
            id={`domain-own-storage-${domain.id}`}
            checked={form.useOwnStorage}
            onCheckedChange={(useOwnStorage: boolean) => setForm({ ...form, useOwnStorage })}
            aria-label="Use separate storage for this domain"
          />
          <span className="text-[13px] text-ds-ink">
            Use separate storage for this domain
            <span className="block text-[12px] text-ds-muted">Save uploads a test file and fetches it through the static subdomain above.</span>
          </span>
        </label>
        {form.useOwnStorage && (
          <S3StorageFields
            value={form.fields}
            onChange={(fields) => setForm({ ...form, fields })}
            hasStoredSecret={Boolean(storedSecret)}
          />
        )}
      </div>
      <div className="flex items-center gap-3 mt-6">
        <DsButton variant="primary" onClick={handleSave} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {form.useOwnStorage ? 'Save & verify' : 'Save'}
        </DsButton>
        {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
      </div>
    </DsCard>
  );
}
