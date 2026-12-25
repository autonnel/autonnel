import React, { useId, useState } from 'react';
import { X } from 'lucide-react';

interface TagInputProps {
  value: string[];
  onChange: (tags: string[]) => void;
  suggestions: string[];
  placeholder?: string;
  label?: string;
  // Takes one value: adding replaces it.
  single?: boolean;
  // Only suggestions can be added; typed text just searches them.
  restricted?: boolean;
}

const MAX_OPTIONS = 100;

const tidy = (raw: string) => raw.trim().replace(/\s+/g, ' ');

export default function TagInput({ value, onChange, suggestions, placeholder = 'Add a tag', label, single = false, restricted = false }: TagInputProps) {
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const chosen = new Set(value.map((t) => t.toLowerCase()));
  const listed = new Map(suggestions.map((s) => [s.toLowerCase(), s]));

  const query = tidy(draft).toLowerCase();
  const available = suggestions.filter((s) => !chosen.has(s.toLowerCase()));
  const matches = available
    .filter((s) => s.toLowerCase().includes(query))
    .sort((a, b) => Number(b.toLowerCase() === query) - Number(a.toLowerCase() === query))
    .slice(0, MAX_OPTIONS);
  // Typed text that lists nothing exactly comes first, so Enter keeps adding what was typed.
  const canCreate = !restricted && query !== '' && !listed.has(query) && !chosen.has(query);
  const options = canCreate ? [tidy(draft), ...matches] : matches;
  const highlighted = Math.min(active, Math.max(options.length - 1, 0));

  const add = (raw: string) => {
    const typed = tidy(raw);
    setDraft('');
    setActive(0);
    if (!typed) return;
    const tag = listed.get(typed.toLowerCase()) ?? (restricted ? null : typed);
    if (!tag || chosen.has(tag.toLowerCase())) return;
    onChange(single ? [tag] : [...value, tag]);
    if (single) setOpen(false);
  };

  const handleChange = (next: string) => {
    setOpen(true);
    setActive(0);
    if (restricted || !next.includes(',')) return setDraft(next);
    const parts = next.split(',');
    const rest = parts.pop() ?? '';
    const added: string[] = [];
    const seen = new Set(chosen);
    for (const part of parts) {
      const tag = tidy(part);
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      added.push(listed.get(tag.toLowerCase()) ?? tag);
    }
    setDraft(rest);
    if (added.length) onChange(single ? added.slice(-1) : [...value, ...added]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (options.length) setActive((highlighted + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && options.length) add(options[highlighted]);
      else if (!restricted) add(draft);
    } else if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };

  const empty = restricted
    ? suggestions.length === 0 ? 'No values listed yet. An admin adds them in Settings > Tags.' : query ? 'No listed value matches' : 'Every listed value is chosen'
    : null;

  return (
    <div className="relative">
      <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-[7px] border border-ds-line bg-ds-card px-2 py-1.5 focus-within:border-ds-ink">
        {value.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-1 rounded-[5px] border border-ds-line bg-ds-surface2 px-1.5 text-[12px] leading-[20px] text-ds-ink">
            {tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              className="text-ds-faint hover:text-ds-ink"
              onClick={() => onChange(value.filter((t) => t !== tag))}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          value={draft}
          placeholder={value.length ? '' : placeholder}
          className="min-w-[120px] flex-1 border-0 bg-transparent p-0 text-[13px] text-ds-ink outline-none placeholder:text-ds-faint"
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            if (draft.trim() && !restricted) add(draft);
            else setDraft('');
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open && (options.length > 0 || empty) && (
        <ul id={listId} role="listbox" className="absolute left-0 right-0 z-20 mt-1 max-h-56 overflow-auto rounded-[7px] border border-ds-line bg-ds-card py-1 shadow-lg">
          {options.map((s, i) => {
            const isNew = canCreate && i === 0;
            return (
              <li
                key={isNew ? '\u0000new' : s}
                role="option"
                aria-selected={i === highlighted}
                className={`cursor-pointer px-3 py-1.5 text-[13px] text-ds-ink ${i === highlighted ? 'bg-ds-surface2' : ''}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(s);
                }}
              >
                {isNew ? <>Add <span className="font-medium">"{s}"</span></> : s}
              </li>
            );
          })}
          {options.length === 0 && empty && <li className="px-3 py-1.5 text-[12.5px] text-ds-muted">{empty}</li>}
        </ul>
      )}
    </div>
  );
}
