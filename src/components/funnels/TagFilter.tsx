import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TagOptionGroup } from '@/lib/tags/filter';

interface TagFilterProps {
  groups: TagOptionGroup[];
  // "Key:value", "Key:" for objects without the key, or a bare value that matches under any key.
  value: string[];
  onChange?: (tags: string[]) => void;
  // Renders the selection as a hidden comma-joined field for GET forms.
  name?: string;
  className?: string;
}

const MENU_WIDTH = 240;

const fold = (text: string) => text.toLowerCase();

export function tagFilterLabel(tags: string[], groups: TagOptionGroup[]): string {
  if (tags.length === 0) return 'All tags';
  const names = tags.map((tag) => {
    const group = groups.find((g) => fold(tag).startsWith(`${fold(g.key)}:`));
    if (!group) return tag;
    const value = tag.slice(group.key.length + 1) || 'not set';
    return groups.length > 1 ? `${group.key}: ${value}` : value;
  });
  return `Tags: ${names.join(', ')}`;
}

export default function TagFilter({ groups, value, onChange, name, className }: TagFilterProps) {
  const [local, setLocal] = useState(value);
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const [search, setSearch] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const selected = onChange ? value : local;
  const selectedKeys = new Set(selected.map(fold));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const commit = (next: string[]) => (onChange ? onChange(next) : setLocal(next));
  // A bare value is a separate condition; with its key it is an alternative to that key's other values.
  const withKey = (tag: string) => {
    const owners = groups.flatMap((g) => g.options.filter((o) => fold(o.value) === fold(tag)).map((o) => `${g.key}:${o.value}`));
    return owners.length === 1 ? owners[0] : tag;
  };
  const toggle = (key: string, value: string) => {
    const own = [`${key}:${value}`, value].filter(Boolean).map(fold);
    const rest = selected.filter((t) => !own.includes(fold(t)));
    commit((rest.length < selected.length ? rest : [...selected, `${key}:${value}`]).map(withKey));
  };
  const isOn = (key: string, value: string) => selectedKeys.has(fold(`${key}:${value}`)) || (value !== '' && selectedKeys.has(fold(value)));

  const query = search.trim().toLowerCase();
  const grouped = groups.length > 1;
  const shown = groups
    .map((g) => {
      const all = !query || (grouped && fold(g.key).includes(query));
      return {
        key: g.key,
        options: all ? g.options : g.options.filter((o) => fold(o.value).includes(query)),
        unset: all && grouped && g.single ? { count: g.unset } : null,
      };
    })
    .filter((g) => g.options.length > 0 || g.unset);
  const label = tagFilterLabel(selected, groups);
  const row = (key: string, value: string, text: string, count?: number) => (
    <label key={`${key}:${value}`} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px] text-ds-ink hover:bg-ds-surface2">
      <input type="checkbox" checked={isOn(key, value)} onChange={() => toggle(key, value)} />
      <span className={`min-w-0 flex-1 truncate ${value ? '' : 'text-ds-muted'}`}>{text}</span>
      {count !== undefined && <span className="font-ds-mono tabular text-[11.5px] text-ds-faint">{count}</span>}
    </label>
  );

  return (
    <div ref={root} className={`relative ${className ?? ''}`}>
      {name && <input type="hidden" name={name} value={selected.join(',')} />}
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={label}
        className="inline-flex h-8 max-w-[240px] items-center gap-1.5 rounded-[7px] border border-ds-line bg-ds-card px-2.5 text-[13px] text-ds-ink hover:bg-ds-surface2"
        onClick={() => {
          const left = root.current?.getBoundingClientRect().left ?? 0;
          setAlignRight(left + MENU_WIDTH > window.innerWidth);
          setOpen((v) => !v);
        }}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
      </button>
      {open && (
        <div className={`absolute ${alignRight ? 'right-0' : 'left-0'} z-30 mt-1 w-[240px] rounded-[8px] border border-ds-line bg-ds-card shadow-lg`}>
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
          <div className="max-h-72 overflow-auto py-1">
            {shown.length === 0 && (
              <div className="px-3 py-2 text-[12.5px] text-ds-muted">{groups.some((g) => g.options.length > 0) ? 'No matching tags' : 'No tags yet'}</div>
            )}
            {shown.map((g) => (
              <div key={g.key} role="group" aria-label={g.key}>
                {grouped && <div className="px-3 pb-0.5 pt-2 text-[11px] font-medium uppercase tracking-[0.02em] text-ds-faint">{g.key}</div>}
                {g.options.map((o) => row(g.key, o.value, o.value, o.count))}
                {g.unset && row(g.key, '', 'Not set', g.unset.count)}
              </div>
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
