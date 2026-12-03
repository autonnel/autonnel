import React, { useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { Button as DsButton } from '@/components/primitives/ds';
import { FormInput } from '@/components/primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { DomainDto, DomainIdentityDto } from '@/contracts/site-config';

export type TextField = Exclude<keyof DomainIdentityDto, 'noindex'>;
export type IdentityForm = Record<TextField, string> & { noindex: boolean | null };
export type FieldSpec = { key: TextField; label: string; placeholder: string; type?: string };

const UPLOADS: Partial<Record<TextField, { kind: 'logo' | 'favicon'; accept: string }>> = {
  logoUrl: { kind: 'logo', accept: 'image/png,image/jpeg,image/webp,image/svg+xml' },
  faviconUrl: { kind: 'favicon', accept: 'image/png,image/x-icon,image/svg+xml,image/webp' },
};

function toForm(d: DomainIdentityDto): IdentityForm {
  return {
    storeName: d.storeName ?? '',
    logoUrl: d.logoUrl ?? '',
    faviconUrl: d.faviconUrl ?? '',
    fromEmail: d.fromEmail ?? '',
    fromName: d.fromName ?? '',
    replyTo: d.replyTo ?? '',
    timeZone: d.timeZone ?? '',
    noindex: d.noindex ?? null,
  };
}

export function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiCallError || err instanceof Error ? err.message : fallback;
}

/** The identity endpoint replaces the whole identity, so every tab keeps and saves all fields. */
export function useDomainIdentity(domain: DomainDto) {
  const [identity, setIdentity] = useState<IdentityForm>(() => toForm(domain));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);

  const set = (key: TextField, value: string) => setIdentity((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const next = await apiCall('PUT /api/settings/domains/:id', { identity }, { params: { id: domain.id } });
      setIdentity(toForm(next));
      setSaved(true);
    } catch (err) {
      setError(errorText(err, 'Save failed'));
    } finally {
      setSaving(false);
    }
  };

  const uploadAsset = async (field: TextField, file: File) => {
    const upload = UPLOADS[field];
    if (!upload) return;
    setUploading(field);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('kind', upload.kind);
      fd.append('file', file);
      const res = await fetch(`/api/settings/domains/${domain.id}/asset`, { method: 'POST', body: fd });
      const data = (await res.json().catch(() => ({}))) as Partial<DomainDto> & { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      set(field, (data[field] as string | null) ?? '');
    } catch (err) {
      setError(errorText(err, 'Upload failed'));
    } finally {
      setUploading(null);
    }
  };

  const renderField = (f: FieldSpec) => {
    const upload = UPLOADS[f.key];
    return (
      <div key={f.key} className="flex flex-col gap-1.5">
        <FormInput label={f.label} type={f.type} value={identity[f.key]} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} />
        {upload && (
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-[12.5px] text-ds-ink cursor-pointer hover:underline">
              {uploading === f.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              Upload {upload.kind}
              <input
                type="file"
                accept={upload.accept}
                className="hidden"
                data-testid={`upload-${upload.kind}`}
                disabled={uploading !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) uploadAsset(f.key, file);
                }}
              />
            </label>
            {identity[f.key] && (
              <img src={identity[f.key]} alt="" className="h-6 max-w-[120px] object-contain border border-ds-line rounded-[4px] bg-[#F9FAFB]" />
            )}
          </div>
        )}
      </div>
    );
  };

  const saveRow = (
    <div className="flex items-center gap-3 mt-5">
      <DsButton variant="primary" onClick={save} disabled={saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" />}
        Save
      </DsButton>
      {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
    </div>
  );

  return { identity, setIdentity, error, renderField, saveRow };
}
