import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { auditEntityHref } from '@/lib/audit/links';
import type { AuditActorKind, AuditEntryView, AuditValue } from '@/lib/audit/types';
import type { AuditActorOptions, AuditPageQuery } from '@/lib/audit/page';

interface Props {
  timezone: string;
  actors: AuditActorOptions;
  initialQuery: AuditPageQuery;
}

const RANGES = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '365d', label: 'Last 365 days' },
  { value: 'custom', label: 'Custom' },
];

const CHANNEL: Record<AuditActorKind, { label: string; style: string }> = {
  session: { label: 'Admin', style: 'bg-ds-surface2 text-ds-slate' },
  rest: { label: 'REST', style: 'bg-sky-50 text-sky-700' },
  mcp: { label: 'MCP', style: 'bg-indigo-50 text-indigo-700' },
  agent: { label: 'Assistant', style: 'bg-violet-50 text-violet-700' },
  watch: { label: 'Watch', style: 'bg-amber-50 text-amber-700' },
  cron: { label: 'Scheduled', style: 'bg-ds-surface2 text-ds-muted' },
  cli: { label: 'CLI', style: 'bg-ds-surface2 text-ds-muted' },
  system: { label: 'System', style: 'bg-ds-surface2 text-ds-muted' },
};

const ACTOR_KINDS: Array<{ kind: AuditActorKind; label: string }> = [
  { kind: 'session', label: 'Signed-in people' },
  { kind: 'rest', label: 'API keys (REST)' },
  { kind: 'mcp', label: 'API keys (MCP)' },
  { kind: 'agent', label: 'Assistant' },
  { kind: 'watch', label: 'Watches' },
  { kind: 'cron', label: 'Scheduled tasks' },
  { kind: 'cli', label: 'CLI' },
  { kind: 'system', label: 'System' },
];

const ACTION_GROUPS = [
  { value: 'page.', label: 'Pages' },
  { value: 'funnel.', label: 'Funnels' },
  { value: 'experiment.', label: 'Experiments' },
  { value: 'domain.', label: 'Domains' },
  { value: 'template.', label: 'Templates' },
  { value: 'config.', label: 'Settings' },
  { value: 'user.', label: 'Users' },
  { value: 'membership.', label: 'Memberships' },
  { value: 'invitation.', label: 'Invitations' },
  { value: 'role.', label: 'Roles' },
  { value: 'api_key.', label: 'API keys' },
  { value: 'payment_account.', label: 'Payment accounts' },
  { value: 'agent.', label: 'Agent' },
  { value: 'watch.', label: 'Watches' },
  { value: 'goal.', label: 'Goals' },
  { value: 'plugin.', label: 'Plugins' },
  { value: 'request', label: 'Other requests' },
];

const ENTITY_TYPES = [
  'page',
  'funnel',
  'experiment',
  'domain',
  'template',
  'config',
  'user',
  'invitation',
  'role',
  'api_key',
  'payment_account',
  'agent_settings',
  'watch',
  'goal',
  'request',
];

interface Filters {
  range: string;
  fromDay: string;
  toDay: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  q: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n: number) => String(n).padStart(2, '0');

function toDayInput(value: string | undefined): string {
  if (!value) return '';
  if (DAY.test(value)) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Custom days are the viewer's local days.
const dayBound = (day: string, end: boolean) => new Date(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}`).toISOString();

function initialFilters(q: AuditPageQuery): Filters {
  const custom = !!(q.from || q.to);
  const actor = q.apiKeyId ? `key:${q.apiKeyId}` : q.actorUserId ? `user:${q.actorUserId}` : q.actorKind ? `kind:${q.actorKind}` : '';
  return {
    range: custom ? 'custom' : (q.range ?? '7d'),
    fromDay: toDayInput(q.from),
    toDay: toDayInput(q.to),
    actor,
    action: q.action ?? '',
    entityType: q.entityType ?? '',
    entityId: q.entityId ?? '',
    q: q.q ?? '',
  };
}

function toParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.range === 'custom') {
    if (f.fromDay) p.set('from', dayBound(f.fromDay, false));
    if (f.toDay) p.set('to', dayBound(f.toDay, true));
  } else {
    p.set('range', f.range);
  }
  const [kind, id] = [f.actor.slice(0, f.actor.indexOf(':')), f.actor.slice(f.actor.indexOf(':') + 1)];
  if (kind === 'kind') p.set('actorKind', id);
  if (kind === 'user') p.set('actorUserId', id);
  if (kind === 'key') p.set('apiKeyId', id);
  if (f.action) p.set('action', f.action);
  if (f.entityType) p.set('entityType', f.entityType);
  if (f.entityId.trim()) p.set('entityId', f.entityId.trim());
  if (f.q.trim()) p.set('q', f.q.trim());
  return p;
}

function formatTime(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const showValue = (v: AuditValue) => (v === null ? '(none)' : String(v));

const EXPORT_TRUNCATED = 'Export limited to the newest 10,000 entries. Narrow the filters to export the rest.';

function attachmentName(disposition: string | null): string {
  return disposition?.match(/filename="([^"]+)"/)?.[1] ?? 'audit-log.csv';
}

function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Request failed (${res.status})`;
}

const input = 'rounded-md border border-ds-line bg-ds-card px-2 py-1 text-[12.5px] text-ds-ink';
const btn = 'rounded-md border border-ds-line px-2.5 py-1 text-xs text-ds-ink hover:bg-ds-surface2 no-underline';
const th = 'py-2 pr-3 font-medium';

function Details({ row, id }: { row: AuditEntryView; id: string }) {
  const pages = row.context?.pages ?? [];
  return (
    <div id={id} role="region" aria-label={`Details of ${row.summary}`} className="space-y-3 text-xs">
      {row.changes && row.changes.length > 0 && (
        <table className="w-full max-w-3xl text-left">
          <thead>
            <tr className="text-ds-muted">
              <th className={th}>Field</th>
              <th className={th}>Before</th>
              <th className={th}>After</th>
            </tr>
          </thead>
          <tbody>
            {row.changes.map((c, i) => (
              <tr key={`${c.field}-${i}`} className="border-t border-ds-line align-top">
                <td className="py-1.5 pr-3 font-ds-mono">{c.field}</td>
                <td className="py-1.5 pr-3 font-ds-mono break-all text-ds-slate">{showValue(c.before)}</td>
                <td className="py-1.5 pr-3 font-ds-mono break-all text-ds-ink">{showValue(c.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pages.length > 0 && (
        <table className="w-full max-w-3xl text-left">
          <thead>
            <tr className="text-ds-muted">
              <th className={th}>Affected page (before the change)</th>
              <th className={th}>Sessions, 3 days</th>
              <th className={th}>From ads</th>
            </tr>
          </thead>
          <tbody>
            {pages.map((p) => (
              <tr key={p.pageId} className="border-t border-ds-line">
                <td className="py-1.5 pr-3 break-all">{p.url ?? p.pageId}</td>
                <td className="py-1.5 pr-3 tabular">{p.visits3d}</td>
                <td className="py-1.5 pr-3 tabular">{p.adVisits3d}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <dl className="grid max-w-3xl grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-ds-muted">Action</dt>
        <dd className="font-ds-mono">{row.action}</dd>
        {row.entityId && (
          <>
            <dt className="text-ds-muted">Entity ID</dt>
            <dd className="font-ds-mono break-all">{row.entityId}</dd>
          </>
        )}
        {row.requestPath && (
          <>
            <dt className="text-ds-muted">Request</dt>
            <dd className="font-ds-mono break-all">{row.requestPath}</dd>
          </>
        )}
        {row.ip && (
          <>
            <dt className="text-ds-muted">IP</dt>
            <dd className="font-ds-mono">{row.ip}</dd>
          </>
        )}
        {row.userAgent && (
          <>
            <dt className="text-ds-muted">User agent</dt>
            <dd className="break-all">{row.userAgent}</dd>
          </>
        )}
        {row.apiKeyId && (
          <>
            <dt className="text-ds-muted">API key ID</dt>
            <dd className="font-ds-mono">{row.apiKeyId}</dd>
          </>
        )}
        {row.agentActionId && (
          <>
            <dt className="text-ds-muted">Assistant action</dt>
            <dd className="font-ds-mono">{row.agentActionId}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

export default function AuditLogPanel({ timezone, actors, initialQuery }: Props) {
  const [filters, setFilters] = useState<Filters>(() => initialFilters(initialQuery));
  const [draft, setDraft] = useState({ entityId: filters.entityId, q: filters.q });
  const [rows, setRows] = useState<AuditEntryView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const params = useMemo(() => toParams(filters), [filters]);
  const customIncomplete = filters.range === 'custom' && !filters.fromDay && !filters.toDay;

  const fetchPage = useCallback(
    async (after: string | null) => {
      const p = new URLSearchParams(params);
      if (after) p.set('cursor', after);
      const res = await fetch(`/api/audit-log?${p.toString()}`);
      if (!res.ok) throw new Error(await readError(res));
      return (await res.json()) as { rows: AuditEntryView[]; nextCursor: string | null };
    },
    [params],
  );

  useEffect(() => {
    if (customIncomplete) return;
    let stale = false;
    setError(null);
    setRows(null);
    setExpanded(null);
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    fetchPage(null)
      .then((page) => {
        if (stale) return;
        setRows(page.rows);
        setCursor(page.nextCursor);
      })
      .catch((err) => {
        if (!stale) setError(err instanceof Error ? err.message : 'Failed to load');
      });
    return () => {
      stale = true;
    };
  }, [fetchPage, params, customIncomplete]);

  // Fetched rather than followed, so the truncation header can be read.
  const exportCsv = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (exporting) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const res = await fetch(e.currentTarget.href);
      if (!res.ok) throw new Error(await readError(res));
      if (res.headers.get('x-audit-export-truncated') === 'true') setExportNotice(EXPORT_TRUNCATED);
      saveFile(await res.blob(), attachmentName(res.headers.get('content-disposition')));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(cursor);
      setRows((r) => [...(r ?? []), ...page.rows]);
      setCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load');
    } finally {
      setLoadingMore(false);
    }
  };

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const applyText = (e: React.FormEvent) => {
    e.preventDefault();
    set({ entityId: draft.entityId, q: draft.q });
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="text-[14px] font-semibold text-ds-ink">Audit log</div>
        <div className="mt-0.5 text-[12.5px] text-ds-muted">
          Who changed what in the admin, through the dashboard, API keys, the assistant and background tasks. Secrets are never shown. Entries are kept for 365 days.
        </div>
      </div>

      <form onSubmit={applyText} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Time range
          <select className={input} value={filters.range} onChange={(e) => set({ range: e.target.value })}>
            {RANGES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {filters.range === 'custom' && (
          <>
            <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
              From
              <input type="date" className={input} value={filters.fromDay} onChange={(e) => set({ fromDay: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
              To
              <input type="date" className={input} value={filters.toDay} onChange={(e) => set({ toDay: e.target.value })} />
            </label>
          </>
        )}
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Actor
          <select className={input} value={filters.actor} onChange={(e) => set({ actor: e.target.value })}>
            <option value="">Anyone</option>
            <optgroup label="Channel">
              {ACTOR_KINDS.map((a) => (
                <option key={a.kind} value={`kind:${a.kind}`}>
                  {a.label}
                </option>
              ))}
            </optgroup>
            {actors.users.length > 0 && (
              <optgroup label="People">
                {actors.users.map((u) => (
                  <option key={u.id} value={`user:${u.id}`}>
                    {u.label}
                  </option>
                ))}
              </optgroup>
            )}
            {actors.keys.length > 0 && (
              <optgroup label="API keys">
                {actors.keys.map((k) => (
                  <option key={k.id} value={`key:${k.id}`}>
                    {k.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Action
          <select className={input} value={filters.action} onChange={(e) => set({ action: e.target.value })}>
            <option value="">All actions</option>
            {ACTION_GROUPS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
            {filters.action && !ACTION_GROUPS.some((a) => a.value === filters.action) && (
              <option value={filters.action}>{filters.action}</option>
            )}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Entity type
          <select className={input} value={filters.entityType} onChange={(e) => set({ entityType: e.target.value })}>
            <option value="">All types</option>
            {[...ENTITY_TYPES, ...(filters.entityType && !ENTITY_TYPES.includes(filters.entityType) ? [filters.entityType] : [])].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Entity ID
          <input className={`${input} w-44`} value={draft.entityId} onChange={(e) => setDraft((d) => ({ ...d, entityId: e.target.value }))} />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
          Search
          <input
            className={`${input} w-52`}
            placeholder="Summary or name"
            value={draft.q}
            onChange={(e) => setDraft((d) => ({ ...d, q: e.target.value }))}
          />
        </label>
        <button type="submit" className={btn}>
          Apply
        </button>
        <a
          className={`${btn} ml-auto`}
          href={`/api/audit-log/export?${params.toString()}`}
          download
          onClick={exportCsv}
          aria-disabled={exporting || undefined}
        >
          {exporting ? 'Exporting...' : 'Export CSV'}
        </a>
      </form>

      {exportNotice && (
        <p role="status" className="text-sm text-amber-700">
          {exportNotice}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {customIncomplete && <p className="text-sm text-ds-muted">Pick a start or end day.</p>}
      {!error && !customIncomplete && rows === null && <p className="text-sm text-ds-muted">Loading...</p>}
      {rows !== null && rows.length === 0 && (
        <p className="py-10 text-center text-sm text-ds-muted">No changes match these filters.</p>
      )}

      {rows !== null && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead>
              <tr className="border-b border-ds-line text-xs uppercase tracking-wide text-ds-muted">
                <th className={th}>Time</th>
                <th className={th}>Actor</th>
                <th className={th}>Action</th>
                <th className={th}>Entity</th>
                <th className={th}>Summary</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const open = expanded === r.id;
                const href = auditEntityHref(r);
                const channel = CHANNEL[r.actorKind] ?? CHANNEL.system;
                const label = r.entityLabel || r.entityId || r.entityType;
                return (
                  <React.Fragment key={r.id}>
                    <tr className="border-b border-ds-line align-top">
                      <td className="whitespace-nowrap py-2.5 pr-3 font-ds-mono text-[12px] text-ds-muted tabular">{formatTime(r.occurredAt, timezone)}</td>
                      <td className="py-2.5 pr-3">
                        <span className={`mr-1.5 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${channel.style}`}>{channel.label}</span>
                        <span className="text-ds-ink">{r.actorLabel}</span>
                      </td>
                      <td className="py-2.5 pr-3 font-ds-mono text-[12px] text-ds-slate">{r.action}</td>
                      <td className="py-2.5 pr-3">
                        <div className="text-[11px] text-ds-muted">{r.entityType}</div>
                        {href ? (
                          <a href={href} className="break-all text-ds-ink hover:underline">
                            {label}
                          </a>
                        ) : (
                          <span className="break-all text-ds-ink">{label}</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        <button
                          type="button"
                          className="text-left text-ds-ink hover:underline"
                          aria-label={`Details for ${r.summary}`}
                          aria-expanded={open}
                          aria-controls={`audit-${r.id}`}
                          onClick={() => setExpanded(open ? null : r.id)}
                        >
                          {r.summary}
                        </button>
                      </td>
                    </tr>
                    {open && (
                      <tr className="border-b border-ds-line bg-ds-surface2">
                        <td colSpan={5} className="px-3 py-3">
                          <Details row={r} id={`audit-${r.id}`} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {cursor && rows !== null && (
        <button type="button" className={btn} onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? 'Loading...' : 'Load older'}
        </button>
      )}
    </div>
  );
}
