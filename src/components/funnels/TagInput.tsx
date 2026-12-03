import React, { useState } from 'react';
import { X } from 'lucide-react';

interface TagInputProps {
  value: string[];
  onChange: (tags: string[]) => void;
  suggestions: string[];
  placeholder?: string;
}

const MAX_SUGGESTIONS = 8;

export default function TagInput({ value, onChange, suggestions, placeholder = 'Add a tag' }: TagInputProps) {
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const chosen = new Set(value.map((t) => t.toLowerCase()));

  const add = (raw: string) => {
    const tag = raw.trim().replace(/\s+/g, ' ');
    setDraft('');
    if (!tag || chosen.has(tag.toLowerCase())) return;
    onChange([...value, tag]);
  };

  const handleChange = (next: string) => {
    if (!next.includes(',')) return setDraft(next);
    const parts = next.split(',');
    const rest = parts.pop() ?? '';
    const added: string[] = [];
    const seen = new Set(chosen);
    for (const part of parts) {
      const tag = part.trim().replace(/\s+/g, ' ');
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      added.push(tag);
    }
    setDraft(rest);
    if (added.length) onChange([...value, ...added]);
  };

  const query = draft.trim().toLowerCase();
  const matches = query
    ? suggestions.filter((s) => !chosen.has(s.toLowerCase()) && s.toLowerCase().includes(query)).slice(0, MAX_SUGGESTIONS)
    : [];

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
          value={draft}
          placeholder={value.length ? '' : placeholder}
          className="min-w-[120px] flex-1 border-0 bg-transparent p-0 text-[13px] text-ds-ink outline-none placeholder:text-ds-faint"
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (draft.trim()) add(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add(draft);
            } else if (e.key === 'Backspace' && !draft && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
        />
      </div>
      {(focused || query) && matches.length > 0 && (
        <ul role="listbox" className="absolute left-0 right-0 z-20 mt-1 max-h-56 overflow-auto rounded-[7px] border border-ds-line bg-ds-card py-1 shadow-lg">
          {matches.map((s) => (
            <li
              key={s}
              role="option"
              aria-selected={false}
              className="cursor-pointer px-3 py-1.5 text-[13px] text-ds-ink hover:bg-ds-surface2"
              onMouseDown={(e) => {
                e.preventDefault();
                add(s);
              }}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
