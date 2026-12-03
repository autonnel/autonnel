import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export interface TagOption {
  tag: string;
  count?: number;
}

interface TagFilterProps {
  options: TagOption[];
  value: string[];
  onChange?: (tags: string[]) => void;
  // Renders the selection as a hidden comma-joined field for GET forms.
  name?: string;
  className?: string;
}

export function tagFilterLabel(tags: string[]): string {
  return tags.length ? `Tags: ${tags.join(', ')}` : 'All tags';
}

export default function TagFilter({ options, value, onChange, name, className }: TagFilterProps) {
  const [local, setLocal] = useState(value);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const selected = onChange ? value : local;
  const selectedKeys = new Set(selected.map((t) => t.toLowerCase()));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const commit = (next: string[]) => (onChange ? onChange(next) : setLocal(next));
  const toggle = (tag: string) => {
    const key = tag.toLowerCase();
    commit(selectedKeys.has(key) ? selected.filter((t) => t.toLowerCase() !== key) : [...selected, tag]);
  };

  const query = search.trim().toLowerCase();
  const shown = query ? options.filter((o) => o.tag.toLowerCase().includes(query)) : options;
  const label = tagFilterLabel(selected);

  return (
    <div ref={root} className={`relative ${className ?? ''}`}>
      {name && <input type="hidden" name={name} value={selected.join(',')} />}
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={label}
        className="inline-flex h-8 max-w-[240px] items-center gap-1.5 rounded-[7px] border border-ds-line bg-ds-card px-2.5 text-[13px] text-ds-ink hover:bg-ds-surface2"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
      </button>
      {open && (
        <div className="absolute left-0 z-30 mt-1 w-[240px] rounded-[8px] border border-ds-line bg-ds-card shadow-lg">
          <div className="border-b border-ds-line p-2">
            <input
              type="search"
              value={search}
              placeholder="Search tags"
              aria-label="Search tags"
              className="h-7 w-full rounded-[6px] border border-ds-line px-2 text-[12.5px] outline-none focus:border-ds-ink"
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="max-h-60 overflow-auto py-1">
            {shown.length === 0 && <div className="px-3 py-2 text-[12.5px] text-ds-muted">{options.length ? 'No matching tags' : 'No tags yet'}</div>}
            {shown.map((o) => (
              <label key={o.tag} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px] text-ds-ink hover:bg-ds-surface2">
                <input type="checkbox" checked={selectedKeys.has(o.tag.toLowerCase())} onChange={() => toggle(o.tag)} />
                <span className="min-w-0 flex-1 truncate">{o.tag}</span>
                {o.count !== undefined && <span className="font-ds-mono tabular text-[11.5px] text-ds-faint">{o.count}</span>}
              </label>
            ))}
          </div>
          {selected.length > 0 && (
            <div className="flex justify-end border-t border-ds-line px-2 py-1.5">
              <button type="button" className="text-[12.5px] text-ds-muted hover:text-ds-ink" onClick={() => commit([])}>
                Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
