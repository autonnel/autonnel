import React, { useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard, Badge as DsBadge } from '@/components/primitives/ds';
import { FormInput, AlertBox, Modal, Switch } from '@/components/primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { DomainDto } from '@/contracts/site-config';

type Domain = Pick<DomainDto, 'id' | 'domain' | 'isPrimary' | 'storeName' | 'fromEmail' | 'noindex'> & {
  pageCount?: number;
  /** Funnels whose own URL is on this domain. */
  funnelUrls?: string[];
  ownStorage?: boolean;
  /** Bound to at least one active payment account; only sent to domain managers. */
  paymentBound?: boolean;
};

interface DomainsPanelProps {
  initialDomains: Domain[];
  initialNoindex: boolean;
  /** SETTINGS_DOMAINS: add, delete, set primary and change site-wide settings. */
  canManage: boolean;
  /** PAGES: read page counts. */
  canManagePages: boolean;
}

export function domainHref(id: string): string {
  return `/pages/domains/${encodeURIComponent(id)}`;
}

export function mergePageCounts(domains: Domain[], counts: Array<{ id: string; pageCount: number }>): Domain[] {
  const byId = new Map(counts.map((c) => [c.id, c.pageCount]));
  return domains.map((d) => ({ ...d, pageCount: byId.get(d.id) ?? d.pageCount ?? 0 }));
}

export default function DomainsPanel({ initialDomains, initialNoindex, canManage, canManagePages }: DomainsPanelProps) {
  const [domains, setDomains] = useState<Domain[]>(initialDomains);
  const [noindex, setNoindex] = useState(initialNoindex);
  const [savingNoindex, setSavingNoindex] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newDomain, setNewDomain] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<{ kind: 'primary' | 'delete'; domain: Domain } | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const openConfirm = (kind: 'primary' | 'delete', domain: Domain) => {
    setConfirmText('');
    setConfirming({ kind, domain });
  };
  const handleToggleNoindex = async (next: boolean) => {
    const previous = noindex;
    setNoindex(next);
    setSavingNoindex(true);
    setError(null);
    try {
      const data = await apiCall('PUT /api/settings/search-indexing', { noindex: next });
      setNoindex(data.noindex);
    } catch (err) {
      setNoindex(previous);
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingNoindex(false);
    }
  };

  // Counts and domain details come from endpoints with different gates; one failing must not drop the other.
  const refresh = async () => {
    const [baseRes, countsRes] = await Promise.allSettled([
      canManage ? apiCall('GET /api/settings/domains', null) : Promise.resolve(null),
      canManagePages ? apiCall('GET /api/page/domains', null) : Promise.resolve(null),
    ]);
    const failure = [baseRes, countsRes].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failure) setError(failure.reason instanceof ApiCallError ? failure.reason.message : 'Failed to load');
    const base = baseRes.status === 'fulfilled' && baseRes.value
      ? baseRes.value.map((d) => ({ id: d.id, domain: d.domain, isPrimary: d.isPrimary, storeName: d.storeName, fromEmail: d.fromEmail, noindex: d.noindex, ownStorage: Boolean(d.storage) }))
      : null;
    const counts = countsRes.status === 'fulfilled' ? countsRes.value : null;
    setDomains((prev) => {
      const prevById = new Map(prev.map((d) => [d.id, d]));
      const next = base
        ? mergePageCounts(
            base.map((d) => ({ ...d, paymentBound: prevById.get(d.id)?.paymentBound ?? false, funnelUrls: prevById.get(d.id)?.funnelUrls })),
            prev.map((d) => ({ id: d.id, pageCount: d.pageCount ?? 0 })),
          )
        : prev;
      return counts ? mergePageCounts(next, counts) : next;
    });
  };

  const handleAdd = async () => {
    if (!newDomain) return;
    setAdding(true);
    setError(null);
    try {
      await apiCall('POST /api/settings/domains', {
        domain: newDomain.trim().toLowerCase(),
        isPrimary: domains.length === 0,
      });
      setShowAdd(false);
      setNewDomain('');
      await refresh();
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Add failed');
    } finally {
      setAdding(false);
    }
  };

  const runConfirmed = async () => {
    if (!confirming) return;
    const { kind, domain } = confirming;
    setConfirmBusy(true);
    setError(null);
    try {
      if (kind === 'primary') {
        await apiCall('PUT /api/settings/domains/:id', { isPrimary: true }, { params: { id: domain.id } });
      } else {
        await apiCall('DELETE /api/settings/domains/:id', null, { params: { id: domain.id } });
      }
      setConfirming(null);
      await refresh();
    } catch (err) {
      setConfirming(null);
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Action failed');
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <div className="text-[12.5px] text-ds-muted">
          Bound domains pointing to this storefront. A page is served only on the domains it is attached to.
          The fallback default domain brands admin alerts and unbound hosts, is preselected for new pages, and is used for links when a page has no default domain of its own.
        </div>
        {canManage && (
          <DsButton variant="primary" onClick={() => setShowAdd(true)} leftIcon={<Plus className="w-3.5 h-3.5" />}>Add domain</DsButton>
        )}
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}

      <DsCard>
        <div className="flex items-start justify-between gap-6">
          <div className="flex flex-col gap-1">
            <label htmlFor="noindex" className="text-[13.5px] font-medium text-ds-ink">
              Discourage search engines from indexing all domains
            </label>
            <div className="text-[12.5px] text-ds-muted max-w-[560px]">
              Serves a blanket <span className="font-ds-mono">Disallow: /</span> robots.txt on every bound domain and marks storefront pages <span className="font-ds-mono">noindex</span> on every domain that has not set its own value in its Branding tab; a domain's own setting wins. It is up to search engines to honor this. The admin dashboard is never indexed.
            </div>
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            {savingNoindex && <Loader2 className="w-3.5 h-3.5 animate-spin text-ds-muted" />}
            <Switch
              id="noindex"
              checked={noindex}
              disabled={savingNoindex || !canManage}
              onCheckedChange={handleToggleNoindex}
              aria-label="Discourage search engines from indexing all domains"
            />
          </div>
        </div>
      </DsCard>

      <DsCard padded={false}>
        {domains.length === 0 ? (
          <div className="px-6 py-16 text-center text-[13px] text-ds-muted">
            No domains bound yet.{canManage ? ' Add one to publish pages.' : ' Ask an administrator to add one to publish pages.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead className="bg-ds-surface2 border-b border-ds-line">
                <tr>
                  <th className="px-4 py-2.5 text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted text-left">Host</th>
                  <th className="px-4 py-2.5 text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted text-left">Status</th>
                  <th className="px-4 py-2.5 text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted text-right">Pages</th>
                  <th className="px-4 py-2.5 text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted text-left">Email sender</th>
                  <th className="px-4 py-2.5 text-[11.5px] uppercase tracking-[0.02em] font-medium text-ds-muted text-right w-[260px]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {domains.map(d => (
                  <tr key={d.id} className="hover:bg-ds-surface2 transition-colors">
                    <td className="px-4 py-3 text-[13.5px] border-b border-[#F3F4F6] font-ds-mono tabular">
                      <a href={domainHref(d.id)} className="text-ds-ink no-underline hover:text-ds-accent font-medium">{d.domain}</a>
                      {d.storeName && <div className="font-sans text-[12px] text-ds-muted mt-0.5">{d.storeName}</div>}
                    </td>
                    <td className="px-4 py-3 border-b border-[#F3F4F6]">
                      <div className="inline-flex gap-1.5">
                        {d.isPrimary && <DsBadge tone="ok">Fallback default</DsBadge>}
                        {(d.noindex ?? noindex) && <DsBadge tone="muted">noindex</DsBadge>}
                        {canManage && d.ownStorage && <DsBadge tone="muted">Own storage</DsBadge>}
                        {canManage && d.paymentBound === false && <DsBadge tone="warn">No payment account</DsBadge>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-ds-ink border-b border-[#F3F4F6] text-right font-ds-mono tabular" data-testid="domain-page-count">
                      {d.pageCount ?? 0}
                    </td>
                    <td className="px-4 py-3 text-[13px] border-b border-[#F3F4F6]" data-testid="domain-sender">
                      {d.fromEmail ? <span className="font-ds-mono text-ds-ink">{d.fromEmail}</span> : <span className="text-ds-muted">Not set</span>}
                    </td>
                    <td className="px-4 py-3 border-b border-[#F3F4F6] text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <a
                          href={domainHref(d.id)}
                          className="inline-flex items-center justify-center font-medium rounded-[7px] h-7 px-2.5 text-[12.5px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] no-underline"
                        >
                          Settings
                        </a>
                        {canManage && (
                          <>
                            {!d.isPrimary && (
                              <DsButton variant="default" size="sm" onClick={() => openConfirm('primary', d)}>Set as fallback default</DsButton>
                            )}
                            <button
                              type="button"
                              onClick={() => openConfirm('delete', d)}
                              className="inline-flex items-center justify-center rounded-[7px] h-7 w-7 bg-ds-card border border-ds-badBorder text-ds-bad hover:bg-[#FEF2F2]"
                              aria-label="Delete"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DsCard>

      {confirming && (() => {
        const { kind, domain } = confirming;
        const blocked = kind === 'delete' && domain.isPrimary && domains.length > 1;
        return (
          <Modal isOpen={true} onClose={() => setConfirming(null)} title={kind === 'primary' ? `Make ${domain.domain} the fallback default?` : `Delete ${domain.domain}?`} maxWidth="md">
            <div className="text-[13px] text-ds-ink flex flex-col gap-2" data-testid="domain-confirm">
              {kind === 'primary' ? (
                <>
                  <p>The fallback default domain is the brand used when no other domain applies. After this change:</p>
                  <ul className="list-disc pl-5 text-ds-muted">
                    <li>new pages and pages created by the API attach to {domain.domain} by default;</li>
                    <li>admin alerts, page previews of pages without a domain, and emails for orders whose domain is gone use this domain's brand;</li>
                    <li>each domain keeps its own store name, logo, favicon, sender, email provider, storage and custom code.</li>
                  </ul>
                </>
              ) : blocked ? (
                <p>This is the fallback default domain. Set another domain as the fallback default first, then delete this one.</p>
              ) : (
                <>
                  <p>This takes the brand on {domain.domain} offline:</p>
                  <ul className="list-disc pl-5 text-ds-muted">
                    <li>{domain.pageCount ?? 0} page attachment{(domain.pageCount ?? 0) === 1 ? '' : 's'} and this domain's custom code are deleted; pages on other domains stay;</li>
                    <li>funnel links that lead only to this domain stop working;</li>
                    {!!domain.funnelUrls?.length && <li>the URLs of these funnels move to their first page's domain: {domain.funnelUrls.join(', ')};</li>}
                    <li>emails for its past orders fall back to the fallback default domain's brand.</li>
                  </ul>
                  <FormInput label={`Type ${domain.domain} to confirm`} value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder={domain.domain} />
                </>
              )}
            </div>
            <div className="flex gap-3 mt-6">
              <DsButton variant="default" onClick={() => setConfirming(null)} className="flex-1">Cancel</DsButton>
              {!blocked && (
                <DsButton
                  variant="primary"
                  onClick={runConfirmed}
                  disabled={confirmBusy || (kind === 'delete' && confirmText.trim().toLowerCase() !== domain.domain)}
                  className="flex-1"
                >
                  {confirmBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {kind === 'primary' ? 'Make fallback default' : 'Delete domain'}
                </DsButton>
              )}
            </div>
          </Modal>
        );
      })()}

      {showAdd && (
        <Modal isOpen={true} onClose={() => setShowAdd(false)} title="Add domain" maxWidth="md">
          <FormInput label="Domain" value={newDomain} onChange={e => setNewDomain(e.target.value)} placeholder="example.com" />
          <div className="flex gap-3 mt-6">
            <DsButton variant="default" onClick={() => setShowAdd(false)} className="flex-1">Cancel</DsButton>
            <DsButton variant="primary" onClick={handleAdd} disabled={!newDomain || adding} className="flex-1">
              {adding && <Loader2 className="h-4 w-4 animate-spin" />}
              Add
            </DsButton>
          </div>
        </Modal>
      )}
    </div>
  );
}
