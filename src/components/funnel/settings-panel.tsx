import React, { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import FormInput from '../primitives/FormInput';
import AlertBox from '../primitives/AlertBox';
import { Modal, Button, Input, Textarea } from '../primitives';
import { Button as DsButton, Card as DsCard, Badge as DsBadge } from '../primitives/ds';
import { apiCall, ApiCallError } from '@/lib/api/client';
import { funnelUrlHref } from '@/lib/funnels/funnel-url';
import type { FunnelUrlDto } from '@/contracts/funnel';
import { dsSelectClass } from '../primitives/field-styles';
import AttributesEditor from '../tags/AttributesEditor';
import { changedAttributes, type Attributes, type TagKeyInfo, type TagOptionGroup } from '@/lib/tags/filter';

interface Funnel {
  id: string;
  name: string;
  description?: string | null;
  attributes: Attributes;
  url: FunnelUrlDto | null;
  createdAt: string;
  updatedAt: string;
}

interface FunnelSettingsProps {
  funnel: Funnel;
  domains: string[];
  /** Address of the first page, used while the funnel has no URL of its own. */
  pageUrl: string | null;
  onUrlChanged?: () => void;
}

const trimPath = (path: string) => path.trim().replace(/^\/+|\/+$/g, '');

export default function FunnelSettings({ funnel, domains, pageUrl, onUrlChanged = () => window.location.reload() }: FunnelSettingsProps) {
  const [name, setName] = useState(funnel.name);
  const [description, setDescription] = useState(funnel.description || '');
  const [savedAttributes, setSavedAttributes] = useState<Attributes>(funnel.attributes);
  const [attributes, setAttributes] = useState<Attributes>(funnel.attributes);
  const [tagging, setTagging] = useState<{ keys: TagKeyInfo[]; groups: TagOptionGroup[] }>({ keys: [], groups: [] });
  const [urlDomain, setUrlDomain] = useState(funnel.url && !funnel.url.followsPage ? funnel.url.domain : '');
  const [urlPath, setUrlPath] = useState(funnel.url?.path ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const savedHref = funnel.url ? funnelUrlHref(funnel.url) : null;
  const path = trimPath(urlPath);
  const url = path || urlDomain ? { ...(urlDomain ? { domain: urlDomain } : {}), path } : null;
  const urlIncomplete = url !== null && path === '';
  const host = urlDomain || (pageUrl ? new URL(pageUrl).host : '');
  const href = path && host ? funnelUrlHref({ domain: host, path }) : null;
  const savedDomain = funnel.url && !funnel.url.followsPage ? funnel.url.domain : '';
  const urlChanged = path !== (funnel.url?.path ?? '') || urlDomain !== savedDomain;
  const tagPatch = changedAttributes(savedAttributes, attributes);
  const tagsChanged = Object.keys(tagPatch).length > 0;

  useEffect(() => {
    apiCall('GET /api/funnel/tags', null)
      .then(setTagging)
      .catch(() => {});
  }, []);

  const handleSave = async () => {
    if (!name.trim()) {
      setError('Funnel name is required');
      return;
    }

    setIsSaving(true);
    setError(null);
    setSuccess(false);

    try {
      const saved = await apiCall('PUT /api/funnel/:funnelId', { name: name.trim(), description: description.trim(), ...(tagsChanged ? { attributes: tagPatch } : {}), ...(urlChanged ? { url } : {}) }, { params: { funnelId: funnel.id } });
      if (tagsChanged) {
        setAttributes(saved.attributes);
        setSavedAttributes(saved.attributes);
      }
      if (urlChanged) {
        onUrlChanged();
        return;
      }
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err) {
      console.error(err);
      setError(err instanceof ApiCallError ? err.message : 'Failed to save settings');
    } finally {
      setIsSaving(false);
    }
  };

  const openDelete = () => {
    setDeleteConfirmText('');
    setDeleteError(null);
    setDeleteOpen(true);
  };

  const closeDelete = () => {
    if (isDeleting) return;
    setDeleteOpen(false);
    setDeleteConfirmText('');
    setDeleteError(null);
  };

  const canConfirmDelete = deleteConfirmText === funnel.name && !isDeleting;

  const handleDelete = async () => {
    if (!canConfirmDelete) return;

    setIsDeleting(true);
    setDeleteError(null);

    try {
      await apiCall('DELETE /api/funnel/:funnelId', null, { params: { funnelId: funnel.id } });
      window.location.href = '/funnels';
    } catch (err) {
      console.error(err);
      setDeleteError(err instanceof ApiCallError ? err.message : 'Failed to delete funnel');
      setIsDeleting(false);
    }
  };

  const hasChanges = name !== funnel.name || description !== (funnel.description || '') || tagsChanged || urlChanged;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="text-[14px] font-semibold text-ds-ink">Funnel settings</div>
        <div className="text-[12.5px] text-ds-muted mt-0.5">
          Manage this funnel's basic information.
        </div>
      </div>

      {error && <AlertBox type="error">{error}</AlertBox>}
      {success && <AlertBox type="success">Settings saved successfully.</AlertBox>}

      <DsCard title="Basic information">
        <div className="flex flex-col gap-4">
          <div>
            <label className="block text-[12.5px] font-medium text-ds-ink mb-1.5">Funnel name</label>
            <FormInput
              value={name}
              maxLength={100}
              onChange={e => setName(e.target.value)}
              placeholder="Enter funnel name"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-ds-ink mb-1.5">Description</label>
            <Textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Optional description for this funnel"
              className="w-full resize-none h-24"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-ds-ink mb-1.5">Tags</label>
            <AttributesEditor entity="funnel" keys={tagging.keys} groups={tagging.groups} value={attributes} onChange={setAttributes} />
            <div className="text-[12px] text-ds-faint mt-1">Used to filter and group funnels in the funnel list, Page data and Ad Journey. Press Enter to add.</div>
          </div>
          <div>
            <div className="block text-[12.5px] font-medium text-ds-ink mb-1.5">Funnel URL</div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-full sm:w-64">
                <select aria-label="Funnel URL domain" className={dsSelectClass} value={urlDomain} onChange={(e) => setUrlDomain(e.target.value)}>
                  <option value="">Same as the first page</option>
                  {domains.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <span className="text-[13px] text-ds-muted">/</span>
              <div className="flex-1 min-w-[180px]">
                <FormInput aria-label="Funnel URL path" value={urlPath} maxLength={100} onChange={(e) => setUrlPath(e.target.value)} placeholder="summer-sale" />
              </div>
            </div>
            <div className="text-[12px] text-ds-faint mt-1 break-all" data-testid="funnel-url-current">
              {urlIncomplete
                ? 'Enter a path.'
                : url && !href
                  ? 'Works once the first page is attached to a domain.'
                : href
                  ? <>Opens the first page at <span className="font-ds-mono text-ds-slate">{href}</span>. {pageUrl && 'The page keeps its own address too.'}{!urlDomain && ' The domain follows the first page.'}</>
                  : pageUrl
                    ? <>The funnel opens at <span className="font-ds-mono text-ds-slate">{pageUrl}</span>.</>
                    : 'The funnel has no address: add a first page that is attached to a domain.'}
            </div>
            {savedHref && savedHref !== href && (
              <AlertBox type="warning" className="mt-2">{savedHref} will stop working after you save. Update ads and links that use it.</AlertBox>
            )}
          </div>
          <div className="flex justify-end">
            <DsButton variant="primary" onClick={handleSave} disabled={isSaving || !hasChanges || urlIncomplete}>
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save changes
            </DsButton>
          </div>
        </div>
      </DsCard>

      <DsCard title="Funnel information">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.06em] text-ds-faint font-medium">Funnel ID</div>
            <code className="text-[12.5px] bg-ds-surface2 border border-ds-line px-2 py-1 rounded font-ds-mono tabular text-ds-slate inline-block mt-1">
              {funnel.id}
            </code>
          </div>
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.06em] text-ds-faint font-medium">Created</div>
            <div className="text-[13px] text-ds-ink mt-1 font-ds-mono tabular">
              {new Date(funnel.createdAt).toLocaleDateString()}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.06em] text-ds-faint font-medium">Last updated</div>
            <div className="text-[13px] text-ds-ink mt-1 font-ds-mono tabular">
              {new Date(funnel.updatedAt).toLocaleDateString()}
            </div>
          </div>
        </div>
      </DsCard>

      <DsCard
        title={
          <span className="flex items-center gap-2">
            Danger zone <DsBadge tone="bad">Destructive</DsBadge>
          </span>
        }
        subtitle="Delete this funnel. All page bindings, ad bindings and experiment variants will be removed."
      >
        <div className="flex">
          <button
            type="button"
            onClick={openDelete}
            disabled={isDeleting}
            className="inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] gap-2 bg-ds-card border border-ds-badBorder text-ds-bad hover:bg-[#FEF2F2] disabled:opacity-50 disabled:pointer-events-none"
          >
            {isDeleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Delete funnel
          </button>
        </div>
      </DsCard>

      {deleteOpen && (
        <Modal isOpen={deleteOpen} onClose={closeDelete} title="Delete funnel" maxWidth="md">
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              This will permanently delete{' '}
              <span className="font-semibold text-foreground">{funnel.name}</span> along with
              all page bindings, ad bindings and experiment variants. This action cannot be undone.
            </p>
            <p className="text-sm text-muted-foreground">
              To confirm, type the funnel name exactly:
            </p>
            <div className="bg-muted/40 border border-border rounded-md px-3 py-2 text-sm font-mono break-all">
              {funnel.name}
            </div>
            <Input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type funnel name to confirm"
              disabled={isDeleting}
              autoFocus
              className="w-full"
            />
            {deleteError && <div className="text-sm text-red-600">{deleteError}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={closeDelete}
                disabled={isDeleting}
              >
                Cancel
              </Button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={!canConfirmDelete}
                className="inline-flex items-center justify-center font-medium rounded-md h-9 px-4 text-sm bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isDeleting ? 'Deleting…' : 'Delete funnel'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
