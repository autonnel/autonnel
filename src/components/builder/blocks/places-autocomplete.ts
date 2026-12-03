import { useCallback, useEffect, useRef, useState } from 'react';

export interface AddressComponent {
  types: string[];
  longText: string;
  shortText: string;
}

export interface PlaceSuggestion {
  placeId: string;
  mainText: string;
  secondaryText: string;
}

export interface FilledAddress {
  address1: string;
  city: string;
  state: string;
  postalCode: string;
}

interface PlaceLike {
  addressComponents?: AddressComponent[];
  fetchFields(opts: { fields: string[] }): Promise<unknown>;
}

interface PlacePrediction {
  placeId: string;
  mainText?: { text: string } | null;
  secondaryText?: { text: string } | null;
  text?: { text: string } | null;
  toPlace?: () => PlaceLike;
}

interface PlacesLibrary {
  AutocompleteSuggestion: {
    fetchAutocompleteSuggestions(req: {
      input: string;
      includedRegionCodes?: string[];
      sessionToken?: object;
    }): Promise<{ suggestions: Array<{ placePrediction?: PlacePrediction | null }> }>;
  };
  AutocompleteSessionToken: new () => object;
  Place: new (opts: { id: string }) => PlaceLike;
}

declare global {
  interface Window {
    google?: { maps?: { importLibrary?: (name: string) => Promise<unknown> } };
    gm_authFailure?: () => void;
  }
}

const ROUTE_FIRST = new Set(['DE', 'NL', 'AT', 'CH', 'BE', 'IT', 'ES', 'SE', 'NO', 'DK', 'FI']);
const DEBOUNCE_MS = 250;
const MIN_CHARS = 3;

export function addressFromComponents(components: AddressComponent[], country: string): FilledAddress {
  const find = (type: string) => components.find((c) => c.types.includes(type));
  const code = country.toUpperCase();
  const number = find('street_number')?.longText ?? '';
  const route = find('route')?.longText ?? '';
  const parts = ROUTE_FIRST.has(code) ? [route, number] : [number, route];
  const region = find('administrative_area_level_1');
  return {
    address1: parts.filter(Boolean).join(' '),
    city: (find('locality') ?? find('postal_town') ?? find('sublocality_level_1'))?.longText ?? '',
    state: region ? (code === 'US' ? region.shortText : region.longText) : '',
    postalCode: find('postal_code')?.longText ?? '',
  };
}

export function resolveMapsKey(prop?: string): string {
  if (typeof window === 'undefined') return prop ?? '';
  return window.__GOOGLE_MAPS_API_KEY__ || prop || '';
}

let warned = false;
function warnOnce(err: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[places-autocomplete] disabled:', err instanceof Error ? err.message : err);
}

const authFailureHandlers = new Set<() => void>();
function onAuthFailure(handler: () => void): () => void {
  window.gm_authFailure = () => authFailureHandlers.forEach((h) => h());
  authFailureHandlers.add(handler);
  return () => authFailureHandlers.delete(handler);
}

let scriptPromise: Promise<void> | null = null;
function ensureMapsScript(key: string): Promise<void> {
  if (window.google?.maps?.importLibrary) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      let script = document.querySelector<HTMLScriptElement>(
        'script[data-autonnel-gmaps], script[src*="maps.googleapis.com/maps/api/js"]',
      );
      if (!script) {
        script = document.createElement('script');
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&loading=async&libraries=places`;
        script.async = true;
        script.dataset.autonnelGmaps = 'true';
        document.head.appendChild(script);
      }
      script.addEventListener('load', () => resolve());
      script.addEventListener('error', () => {
        scriptPromise = null;
        reject(new Error('Google Maps script failed to load'));
      });
    });
  }
  return scriptPromise;
}

export function usePlacesAutocomplete(opts: { country: string; enabled: boolean; apiKey?: string }) {
  const key = opts.enabled ? resolveMapsKey(opts.apiKey) : '';
  const [available, setAvailable] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const libRef = useRef<PlacesLibrary | null>(null);
  const failedRef = useRef(false);
  const tokenRef = useRef<object | null>(null);
  const predictionsRef = useRef(new Map<string, PlacePrediction>());
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const countryRef = useRef(opts.country);
  countryRef.current = opts.country;

  const disable = useCallback((err: unknown) => {
    failedRef.current = true;
    setAvailable(false);
    setSuggestions([]);
    warnOnce(err);
  }, []);

  const loadLibrary = useCallback(async (): Promise<PlacesLibrary | null> => {
    if (!key || failedRef.current) return null;
    if (libRef.current) return libRef.current;
    try {
      await ensureMapsScript(key);
      const importLibrary = window.google?.maps?.importLibrary;
      if (!importLibrary) throw new Error('google.maps.importLibrary is unavailable');
      libRef.current = (await importLibrary('places')) as PlacesLibrary;
      setAvailable(true);
      return libRef.current;
    } catch (err) {
      disable(err);
      return null;
    }
  }, [key, disable]);

  useEffect(() => {
    if (!key) return;
    void loadLibrary();
    return onAuthFailure(() => disable(new Error('Google Maps rejected the API key')));
  }, [key, loadLibrary, disable]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const clear = useCallback(() => {
    seqRef.current++;
    clearTimeout(timerRef.current);
    setSuggestions([]);
  }, []);

  const query = useCallback(
    (text: string) => {
      clearTimeout(timerRef.current);
      const seq = ++seqRef.current;
      const input = text.trim();
      if (input.length < MIN_CHARS) {
        setSuggestions([]);
        return;
      }
      timerRef.current = setTimeout(async () => {
        const lib = await loadLibrary();
        if (!lib || seq !== seqRef.current) return;
        tokenRef.current ??= new lib.AutocompleteSessionToken();
        const region = countryRef.current.toLowerCase();
        try {
          const res = await lib.AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input,
            ...(region ? { includedRegionCodes: [region] } : {}),
            sessionToken: tokenRef.current,
          });
          if (seq !== seqRef.current) return;
          const predictions = res.suggestions.flatMap((s) => (s.placePrediction ? [s.placePrediction] : []));
          predictionsRef.current = new Map(predictions.map((p) => [p.placeId, p]));
          setSuggestions(
            predictions.map((p) => ({
              placeId: p.placeId,
              mainText: p.mainText?.text ?? p.text?.text ?? '',
              secondaryText: p.secondaryText?.text ?? '',
            })),
          );
        } catch (err) {
          disable(err);
        }
      }, DEBOUNCE_MS);
    },
    [loadLibrary, disable],
  );

  const select = useCallback(
    async (suggestion: PlaceSuggestion): Promise<FilledAddress | null> => {
      clear();
      const lib = await loadLibrary();
      if (!lib) return null;
      const prediction = predictionsRef.current.get(suggestion.placeId);
      try {
        const place = prediction?.toPlace ? prediction.toPlace() : new lib.Place({ id: suggestion.placeId });
        await place.fetchFields({ fields: ['addressComponents'] });
        return addressFromComponents(place.addressComponents ?? [], countryRef.current);
      } catch (err) {
        warnOnce(err);
        return null;
      } finally {
        tokenRef.current = null;
      }
    },
    [clear, loadLibrary],
  );

  return { available, suggestions, query, select, clear };
}
