import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Checkbox, Radio, dsFieldHintClass } from '@/components/primitives';
import { Badge as DsBadge } from '@/components/primitives/ds';
import { apiCall } from '@/lib/api/client';
import type { PageDomainDto } from '@/contracts/pages';

export function toggleDomain(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id];
}

export function defaultDomainSelection(domains: PageDomainDto[]): string[] {
  return domains.filter((d) => d.isPrimary).map((d) => d.id);
}

// Mirrors the server rule: the current default if still selected, else the primary domain when
// selected, else the first one picked. `selected` is in attach order.
export function pickDefaultDomain(domains: PageDomainDto[], selected: string[], current: string | null): string | null {
  const picked = selected
    .map((id) => domains.find((d) => d.id === id))
    .filter((d): d is PageDomainDto => Boolean(d));
  if (current && picked.some((d) => d.id === current)) return current;
  return (picked.find((d) => d.isPrimary) ?? picked[0])?.id ?? null;
}

export function defaultSelectedHost(domains: PageDomainDto[], selected: string[], current: string | null = null): string | null {
  const id = pickDefaultDomain(domains, selected, current);
  return domains.find((d) => d.id === id)?.host ?? null;
}

export function usePageDomains(): { domains: PageDomainDto[]; loaded: boolean; failed: boolean } {
  const [domains, setDomains] = useState<PageDomainDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    apiCall('GET /api/page/domains', null)
      .then((rows) => {
        if (!cancelled) setDomains(rows.map((d) => ({ id: d.id, host: d.host, isPrimary: d.isPrimary })));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { domains, loaded, failed };
}

// Selection for the create panels: primary pre-checked once the list loads.
// Request values stay undefined until then (or if loading fails), so the server defaults apply.
export function useCreateDomainSelection() {
  const { domains, loaded, failed } = usePageDomains();
  const [selected, setSelected] = useState<string[] | null>(null);
  const [chosenDefault, setChosenDefault] = useState<string | null>(null);
  useEffect(() => {
    if (loaded && !failed && selected === null) setSelected(defaultDomainSelection(domains));
  }, [loaded, failed, domains, selected]);
  const defaultId = pickDefaultDomain(domains, selected ?? [], chosenDefault);
  return {
    domains,
    loaded,
    failed,
    selected: selected ?? [],
    setSelected: (next: string[]) => setSelected(next),
    defaultId,
    setDefaultId: (id: string) => setChosenDefault(id),
    requestValue: selected === null ? undefined : selected,
    defaultRequestValue: selected === null ? undefined : defaultId ?? undefined,
    host: defaultSelectedHost(domains, selected ?? [], chosenDefault),
  };
}

interface DomainMultiSelectProps {
  domains: PageDomainDto[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  loaded?: boolean;
  failed?: boolean;
  /** With `onDefaultChange`, selected domains get a "Default" radio; the shown default follows `pickDefaultDomain`. */
  defaultId?: string | null;
  onDefaultChange?: (id: string) => void;
}

const SEARCH_THRESHOLD = 6;

export default function DomainMultiSelect({
  domains, value, onChange, disabled, loaded = true, failed = false, defaultId = null, onDefaultChange,
}: DomainMultiSelectProps) {
  const radioName = useId();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledToSelection = useRef(false);
  useEffect(() => {
    const list = listRef.current;
    if (scrolledToSelection.current || !list || value.length === 0) return;
    const row = list.querySelector<HTMLElement>('[data-selected="true"]');
    if (!row) return;
    scrolledToSelection.current = true;
    list.scrollTop = row.offsetTop;
  }, [value, domains, loaded, failed]);
  if (!loaded) return <span className={dsFieldHintClass}>Loading domains...</span>;
  if (failed) return <span className={dsFieldHintClass}>Could not load domains. The page is attached to the fallback default domain.</span>;
  if (domains.length === 0) {
    return (
      <span className={dsFieldHintClass} data-testid="domain-multiselect-empty">
        No domains yet. <a href="/pages?tab=domains" className="text-ds-accent hover:underline">Bind a domain</a> to publish pages.
      </span>
    );
  }
  const shownDefault = onDefaultChange ? pickDefaultDomain(domains, value, defaultId) : null;
  const searchable = domains.length > SEARCH_THRESHOLD;
  const needle = query.trim().toLowerCase();
  const visible = needle ? domains.filter((d) => d.host.toLowerCase().includes(needle)) : domains;
  return (
    <div className="rounded-[8px] border border-ds-line bg-ds-card overflow-hidden" data-testid="domain-multiselect">
      {searchable && (
        <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-ds-line bg-ds-surface2">
          <Search className="h-3.5 w-3.5 text-ds-muted shrink-0" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${domains.length} domains`}
            aria-label="Search domains"
            className="flex-1 min-w-0 bg-transparent text-[12.5px] text-ds-ink placeholder:text-ds-faint outline-none"
          />
          <span className="text-[11.5px] text-ds-muted shrink-0" data-testid="domain-multiselect-count">
            {value.length} selected
          </span>
        </div>
      )}
      <div ref={listRef} className="relative max-h-[208px] overflow-y-auto divide-y divide-ds-line">
        {visible.length === 0 && (
          <div className="px-3 py-2 text-[12px] text-ds-muted">No domain matches "{query.trim()}".</div>
        )}
        {visible.map((d) => (
          <div key={d.id} data-selected={value.includes(d.id)} className="flex items-center gap-3 px-3 h-9">
            <label className="flex-1 min-w-0 inline-flex items-center gap-2 text-[13px] text-ds-ink cursor-pointer">
              <Checkbox
                checked={value.includes(d.id)}
                disabled={disabled}
                onChange={() => onChange(toggleDomain(value, d.id))}
                aria-label={d.host}
              />
              <span className="font-ds-mono truncate">{d.host}</span>
              {d.isPrimary && <DsBadge tone="muted">Fallback default</DsBadge>}
            </label>
            {onDefaultChange && value.includes(d.id) && (
              <label className="shrink-0 inline-flex items-center gap-1.5 text-[12px] text-ds-muted cursor-pointer">
                <Radio
                  name={radioName}
                  checked={shownDefault === d.id}
                  disabled={disabled}
                  onChange={() => onDefaultChange(d.id)}
                  aria-label={`Default: ${d.host}`}
                />
                Default
              </label>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
