import { useEffect, useState } from 'react';
import { Loader2, Plus, Upload } from 'lucide-react';
import { Modal, FormInput, FormTextarea, AlertBox } from '@/components/primitives';
import { Button as DsButton, Card as DsCard, Badge as DsBadge } from '@/components/primitives/ds';
import { apiCall, ApiCallError } from '@/lib/api/client';
import { inferContentType, isTextContentType } from '@/modules/site-config/domain/domain-file';
import type { DomainFileDto, DomainFilesListDto } from '@/contracts/site-config';

interface DomainFilesPanelProps {
  domainId: string;
  host: string;
  noindex: boolean;
}

type Dialog =
  | { kind: 'text'; file: DomainFileDto | null }
  | { kind: 'upload'; file: DomainFileDto | null };

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatLimit(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? `HTTP ${res.status}`;
}

// Files served at exact paths on this domain only (sitemap.xml, ads.txt, verification files).
export default function DomainFilesPanel({ domainId, host, noindex }: DomainFilesPanelProps) {
  const [data, setData] = useState<DomainFilesListDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const base = `/api/settings/domains/${encodeURIComponent(domainId)}/files`;

  const load = () =>
    apiCall('GET /api/settings/domains/:id/files', null, { params: { id: domainId } })
      .then(setData)
      .catch((err) => setError(err instanceof ApiCallError ? err.message : 'Failed to load'));

  useEffect(() => {
    void load();
  }, [domainId]);

  const remove = async (file: DomainFileDto) => {
    if (!confirm(`Delete ${file.path}?`)) return;
    try {
      await apiCall('DELETE /api/settings/domains/:id/files/:fileId', null, { params: { id: domainId, fileId: file.id } });
      await load();
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Failed to delete');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="text-[12.5px] text-ds-muted">
          Files are served on <span className="font-ds-mono">https://{host}</span> at their exact path. Changes can take up to a minute to appear.
        </div>
        <div className="flex gap-2 shrink-0">
          <DsButton variant="default" onClick={() => setDialog({ kind: 'text', file: null })} leftIcon={<Plus className="w-3.5 h-3.5" />}>
            New text file
          </DsButton>
          <DsButton variant="primary" onClick={() => setDialog({ kind: 'upload', file: null })} leftIcon={<Upload className="w-3.5 h-3.5" />}>
            Upload
          </DsButton>
        </div>
      </div>

      {error && <AlertBox type="error">{error}</AlertBox>}

      {!data ? (
        <div className="flex justify-center py-12"><Loader2 className="w-5 h-5 animate-spin text-ds-muted" /></div>
      ) : data.files.length === 0 ? (
        <DsCard padded={false}>
          <div className="px-6 py-16 flex flex-col items-center text-center gap-3">
            <div className="text-[14px] font-semibold text-ds-ink">No files</div>
            <div className="text-[12.5px] text-ds-muted max-w-[380px]">
              Put files such as sitemap.xml, ads.txt, robots.txt or search console and ad platform verification files at the root of this domain.
            </div>
          </div>
        </DsCard>
      ) : (
        <DsCard padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-[11.5px] text-ds-muted border-b border-ds-line">
                  <th className="px-4 py-2 font-medium">Path</th>
                  <th className="px-4 py-2 font-medium">Type</th>
                  <th className="px-4 py-2 font-medium">Size</th>
                  <th className="px-4 py-2 font-medium">Updated</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {data.files.map((file) => (
                  <tr key={file.id} className="border-b border-ds-line last:border-0">
                    <td className="px-4 py-2.5">
                      <span className="font-ds-mono text-ds-ink">{file.path}</span>
                      {file.path === '/robots.txt' && noindex && (
                        <DsBadge className="ml-2">Overridden while this domain is noindex</DsBadge>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-ds-muted">{file.contentType}</td>
                    <td className="px-4 py-2.5 text-ds-muted">{formatBytes(file.size)}</td>
                    <td className="px-4 py-2.5 text-ds-muted">{new Date(file.updatedAt).toLocaleString()}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-3">
                      <a href={`https://${host}${file.path}`} target="_blank" rel="noreferrer" className="text-ds-ink">Open</a>
                      {file.isText ? (
                        <button type="button" onClick={() => setDialog({ kind: 'text', file })}>Edit</button>
                      ) : (
                        <button type="button" onClick={() => setDialog({ kind: 'upload', file })}>Replace</button>
                      )}
                      <a href={`${base}/${encodeURIComponent(file.id)}/content`} className="text-ds-ink">Download</a>
                      <button type="button" className="text-red-600" onClick={() => remove(file)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DsCard>
      )}

      {data && (
        <div className="text-[12px] text-ds-muted text-right">
          {data.usage.count} of {data.limits.maxFiles} files, {formatBytes(data.usage.bytes)} of {formatLimit(data.limits.maxBytes)}
        </div>
      )}

      {dialog?.kind === 'text' && (
        <TextFileDialog base={base} file={dialog.file} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void load(); }} />
      )}
      {dialog?.kind === 'upload' && (
        <UploadDialog base={base} file={dialog.file} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void load(); }} />
      )}
    </div>
  );
}

const FALLBACK_TYPE = 'application/octet-stream';

function detectContentType(path: string, picked?: File | null): string {
  const fromPath = path ? inferContentType(path) : FALLBACK_TYPE;
  if (fromPath !== FALLBACK_TYPE || !picked?.type) return path || picked ? fromPath : '';
  return isTextContentType(picked.type) ? `${picked.type}; charset=utf-8` : picked.type;
}

function useContentTypeField({ detected, initial }: { detected: string; initial?: string }) {
  const [override, setOverride] = useState<string | null>(initial ?? null);
  const value = override ?? detected;
  const overridden = override !== null && override !== detected;
  return {
    value,
    field: (
      <div>
        <FormInput
          id="file-content-type"
          label="Content type"
          value={value}
          onChange={(e) => setOverride(e.target.value)}
          placeholder="Detected from the file"
          hint={overridden ? undefined : 'Detected from the file. Edit it to override.'}
          className="font-mono"
        />
        {overridden && (
          <button type="button" onClick={() => setOverride(null)} className="mt-1 text-[12px] text-ds-accent hover:underline">
            Use detected type
          </button>
        )}
      </div>
    ),
  };
}

interface DialogProps {
  base: string;
  file: DomainFileDto | null;
  onClose: () => void;
  onSaved: () => void;
}

function TextFileDialog({ base, file, onClose, onSaved }: DialogProps) {
  const [path, setPath] = useState(file?.path ?? '/');
  const contentType = useContentTypeField({ detected: detectContentType(path), initial: file?.contentType });
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(!!file);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    fetch(`${base}/${encodeURIComponent(file.id)}/content`)
      .then(async (res) => (res.ok ? setContent(await res.text()) : setError(await errorMessage(res))))
      .catch(() => setError('Failed to load the file'))
      .finally(() => setLoading(false));
  }, [file?.id]);

  const save = async () => {
    setSaving(true);
    setError(null);
    const body = { path, contentType: contentType.value || inferContentType(path), content, encoding: 'utf8' };
    const res = await fetch(file ? `${base}/${encodeURIComponent(file.id)}` : base, {
      method: file ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(false);
    if (!res) return setError('Network error');
    if (!res.ok) return setError(await errorMessage(res));
    onSaved();
  };

  return (
    <Modal isOpen={true} onClose={onClose} title={file ? `Edit ${file.path}` : 'New text file'} maxWidth="2xl">
      {error && <AlertBox type="error">{error}</AlertBox>}
      <FormInput id="file-path" label="Path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/sitemap.xml" className="font-mono" />
      {contentType.field}
      {loading ? (
        <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-ds-muted" /></div>
      ) : (
        <FormTextarea id="file-content" label="Content" value={content} onChange={(e) => setContent(e.target.value)} rows={14} className="font-mono" />
      )}
      <div className="flex gap-3 pt-2">
        <DsButton variant="default" onClick={onClose} className="flex-1">Cancel</DsButton>
        <DsButton variant="primary" onClick={save} disabled={saving || loading || !path} className="flex-1">
          {saving ? 'Saving...' : 'Save'}
        </DsButton>
      </div>
    </Modal>
  );
}

function UploadDialog({ base, file, onClose, onSaved }: DialogProps) {
  const [path, setPath] = useState(file?.path ?? '');
  const [picked, setPicked] = useState<File | null>(null);
  const contentType = useContentTypeField({ detected: detectContentType(path, picked), initial: file?.contentType });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (next: File | null) => {
    setPicked(next);
    if (next && !file) setPath(`/${next.name}`);
  };

  const save = async () => {
    if (!picked) return;
    setSaving(true);
    setError(null);
    const form = new FormData();
    form.set('path', path);
    if (contentType.value) form.set('contentType', contentType.value);
    form.set('file', picked);
    const res = await fetch(file ? `${base}/${encodeURIComponent(file.id)}` : base, { method: file ? 'PUT' : 'POST', body: form }).catch(() => null);
    setSaving(false);
    if (!res) return setError('Network error');
    if (!res.ok) return setError(await errorMessage(res));
    onSaved();
  };

  return (
    <Modal isOpen={true} onClose={onClose} title={file ? `Replace ${file.path}` : 'Upload file'} maxWidth="lg">
      {error && <AlertBox type="error">{error}</AlertBox>}
      <div className="space-y-1.5">
        <label htmlFor="file-upload" className="text-[12.5px] font-medium text-ds-ink">File</label>
        <input id="file-upload" type="file" onChange={(e) => pick(e.target.files?.[0] ?? null)} className="block w-full text-[13px]" />
      </div>
      <FormInput id="file-path" label="Path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/file.png" className="font-mono" />
      {contentType.field}
      <div className="flex gap-3 pt-2">
        <DsButton variant="default" onClick={onClose} className="flex-1">Cancel</DsButton>
        <DsButton variant="primary" onClick={save} disabled={saving || !picked || !path} className="flex-1">
          {saving ? 'Saving...' : 'Save'}
        </DsButton>
      </div>
    </Modal>
  );
}
