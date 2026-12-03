import React, { useRef, useState } from 'react';
import { usePlacesAutocomplete, type FilledAddress, type PlaceSuggestion } from './places-autocomplete';
import { PlacesSuggestionList, usePlacesKeyboard } from './PlacesSuggestionList';

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'onKeyDown' | 'onBlur' | 'value'>;

export function PlacesAddressInput({
  value,
  country,
  enabled = true,
  apiKey,
  borderColor,
  onChange,
  onFill,
  inputRef,
  inputProps,
  places: external,
}: {
  value: string;
  country: string;
  enabled?: boolean;
  apiKey?: string;
  borderColor: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onFill: (address: FilledAddress, suggestion: PlaceSuggestion) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  inputProps?: InputProps;
  places?: ReturnType<typeof usePlacesAutocomplete>;
}) {
  const own = usePlacesAutocomplete({ country, enabled: enabled && !external, apiKey });
  const places = external ?? own;
  const [open, setOpen] = useState(false);
  const editSeq = useRef(0);

  const pick = async (suggestion: PlaceSuggestion) => {
    setOpen(false);
    const seq = ++editSeq.current;
    const filled = await places.select(suggestion);
    if (filled && seq === editSeq.current) onFill(filled, suggestion);
  };

  const keyboard = usePlacesKeyboard(
    places.suggestions.length,
    (index) => void pick(places.suggestions[index]),
    () => setOpen(false),
  );

  return (
    <div style={{ position: 'relative' }}>
      <input
        type="text"
        {...inputProps}
        ref={inputRef}
        value={value}
        autoComplete={places.available ? 'off' : inputProps?.autoComplete}
        onChange={(e) => {
          editSeq.current++;
          onChange(e);
          places.query(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (open) keyboard.onKeyDown(e);
          else if (e.key === 'ArrowDown' && places.suggestions.length > 0) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          keyboard.reset();
        }}
      />
      <PlacesSuggestionList
        suggestions={places.suggestions}
        open={open && places.available}
        activeIndex={keyboard.activeIndex}
        borderColor={borderColor}
        onSelect={(s) => void pick(s)}
      />
    </div>
  );
}
