import React, { useCallback, useEffect, useState } from 'react';
import type { PlaceSuggestion } from './places-autocomplete';

export function PlacesSuggestionList({
  suggestions,
  open,
  activeIndex,
  borderColor,
  onSelect,
}: {
  suggestions: PlaceSuggestion[];
  open: boolean;
  activeIndex: number;
  borderColor: string;
  onSelect: (suggestion: PlaceSuggestion) => void;
}) {
  if (!open || suggestions.length === 0) return null;
  return (
    <div
      role="listbox"
      style={{
        position: 'absolute',
        top: '100%',
        left: 0,
        right: 0,
        zIndex: 1000,
        marginTop: 4,
        background: '#ffffff',
        border: '1px solid ' + borderColor,
        borderRadius: 8,
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.12)',
        overflow: 'hidden',
      }}
    >
      {suggestions.map((s, i) => (
        <div
          key={s.placeId}
          role="option"
          aria-selected={i === activeIndex}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(s);
          }}
          style={{
            padding: '10px 12px',
            cursor: 'pointer',
            fontSize: 14,
            lineHeight: 1.35,
            color: '#111827',
            textAlign: 'left',
            background: i === activeIndex ? '#f3f4f6' : '#ffffff',
          }}
        >
          <span style={{ fontWeight: 600 }}>{s.mainText}</span>{' '}
          <span style={{ color: '#6b7280' }}>{s.secondaryText}</span>
        </div>
      ))}
    </div>
  );
}

export function usePlacesKeyboard(count: number, onPick: (index: number) => void, onClose: () => void) {
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    setActiveIndex(-1);
  }, [count]);

  const reset = useCallback(() => setActiveIndex(-1), []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (count === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, count - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      onPick(activeIndex);
    } else if (e.key === 'Escape') {
      setActiveIndex(-1);
      onClose();
    }
  };

  return { activeIndex, onKeyDown, reset };
}
