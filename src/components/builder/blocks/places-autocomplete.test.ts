import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  addressFromComponents,
  resolveMapsKey,
  usePlacesAutocomplete,
  type AddressComponent,
} from './places-autocomplete';

const c = (types: string[], longText: string, shortText = longText): AddressComponent => ({ types, longText, shortText });

describe('addressFromComponents', () => {
  it('maps a US address with number first and state code', () => {
    const out = addressFromComponents(
      [
        c(['street_number'], '1600'),
        c(['route'], 'Amphitheatre Parkway', 'Amphitheatre Pkwy'),
        c(['locality', 'political'], 'Mountain View'),
        c(['administrative_area_level_1', 'political'], 'California', 'CA'),
        c(['country', 'political'], 'United States', 'US'),
        c(['postal_code'], '94043'),
      ],
      'US',
    );
    expect(out).toEqual({ address1: '1600 Amphitheatre Parkway', city: 'Mountain View', state: 'CA', postalCode: '94043' });
  });

  it('puts the route first in DE and uses the long state name', () => {
    const out = addressFromComponents(
      [
        c(['street_number'], '5'),
        c(['route'], 'Hauptstraße'),
        c(['locality'], 'Berlin'),
        c(['administrative_area_level_1'], 'Berlin', 'BE'),
        c(['postal_code'], '10115'),
      ],
      'DE',
    );
    expect(out).toEqual({ address1: 'Hauptstraße 5', city: 'Berlin', state: 'Berlin', postalCode: '10115' });
  });

  it('falls back to postal_town for the city', () => {
    const out = addressFromComponents(
      [c(['street_number'], '10'), c(['route'], 'Downing Street'), c(['postal_town'], 'London'), c(['postal_code'], 'SW1A 2AA')],
      'GB',
    );
    expect(out.city).toBe('London');
    expect(out.address1).toBe('10 Downing Street');
  });

  it('falls back to sublocality_level_1 for the city', () => {
    const out = addressFromComponents([c(['route'], 'Main St'), c(['sublocality_level_1', 'sublocality'], 'Brooklyn')], 'US');
    expect(out.city).toBe('Brooklyn');
  });

  it('route only: no street number and no undefined', () => {
    const out = addressFromComponents([c(['route'], 'Hauptstraße'), c(['locality'], 'Berlin')], 'DE');
    expect(out).toEqual({ address1: 'Hauptstraße', city: 'Berlin', state: '', postalCode: '' });
  });
});

type FetchArgs = { input: string; includedRegionCodes: string[]; sessionToken: object };

function installGoogle(opts: { fetchImpl?: (req: FetchArgs) => Promise<unknown>; rejectImport?: boolean } = {}) {
  class AutocompleteSessionToken {}
  const fetchFields = vi.fn(async function (this: { addressComponents?: AddressComponent[] }) {
    this.addressComponents = [c(['street_number'], '1600'), c(['route'], 'Amphitheatre Parkway'), c(['locality'], 'Mountain View'), c(['administrative_area_level_1'], 'California', 'CA'), c(['postal_code'], '94043')];
  });
  const placeCtor = vi.fn();
  class Place {
    addressComponents?: AddressComponent[];
    constructor(o: unknown) { placeCtor(o); }
    fetchFields = fetchFields;
  }
  const prediction = (placeId: string, main: string, secondary: string) => ({
    placeId,
    mainText: { text: main },
    secondaryText: { text: secondary },
    toPlace: () => new Place({ id: placeId }),
  });
  const fetchSuggestions = vi.fn(async (req: FetchArgs) => {
    if (opts.fetchImpl) {
      const raw = (await opts.fetchImpl(req)) as { ids: string[] };
      return { suggestions: raw.ids.map((id) => ({ placePrediction: prediction(id, id, '') })) };
    }
    return { suggestions: [{ placePrediction: prediction(`p-${req.input}`, req.input, 'Somewhere') }] };
  });
  const importLibrary = vi.fn(async () => {
    if (opts.rejectImport) throw new Error('boom');
    return { AutocompleteSuggestion: { fetchAutocompleteSuggestions: fetchSuggestions }, AutocompleteSessionToken, Place };
  });
  (window as any).google = { maps: { importLibrary } };
  return { fetchSuggestions, importLibrary, placeCtor, fetchFields };
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

describe('usePlacesAutocomplete', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (window as any).__GOOGLE_MAPS_API_KEY__ = 'test-key';
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (window as any).google;
    delete (window as any).__GOOGLE_MAPS_API_KEY__;
    vi.restoreAllMocks();
  });

  it('debounces and requires 3 chars', async () => {
    const g = installGoogle();
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    await flush();
    act(() => result.current.query('16'));
    await flush();
    expect(g.fetchSuggestions).not.toHaveBeenCalled();
    act(() => result.current.query('160'));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    act(() => result.current.query('1600'));
    await flush();
    expect(g.fetchSuggestions).toHaveBeenCalledTimes(1);
    expect(g.fetchSuggestions.mock.calls[0][0]).toMatchObject({ input: '1600', includedRegionCodes: ['us'] });
    expect(result.current.suggestions).toEqual([{ placeId: 'p-1600', mainText: '1600', secondaryText: 'Somewhere' }]);
    expect(result.current.available).toBe(true);
  });

  it('uses current country', async () => {
    const g = installGoogle();
    const { result, rerender } = renderHook((p: { country: string }) => usePlacesAutocomplete({ country: p.country, enabled: true }), {
      initialProps: { country: 'US' },
    });
    rerender({ country: 'CA' });
    act(() => result.current.query('100 Queen'));
    await flush();
    expect(g.fetchSuggestions.mock.calls[0][0].includedRegionCodes).toEqual(['ca']);
  });

  it('session token resets after select', async () => {
    const g = installGoogle();
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    act(() => result.current.query('1600'));
    await flush();
    act(() => result.current.query('1600 A'));
    await flush();
    const [first, second] = g.fetchSuggestions.mock.calls.map((call) => call[0].sessionToken);
    expect(first).toBe(second);
    let filled: unknown;
    await act(async () => {
      filled = await result.current.select(result.current.suggestions[0]);
    });
    expect(filled).toEqual({ address1: '1600 Amphitheatre Parkway', city: 'Mountain View', state: 'CA', postalCode: '94043' });
    expect(g.placeCtor).toHaveBeenCalledWith({ id: 'p-1600 A' });
    expect(result.current.suggestions).toEqual([]);
    act(() => result.current.query('1601'));
    await flush();
    expect(g.fetchSuggestions.mock.calls[2][0].sessionToken).not.toBe(first);
  });

  it('ignores stale responses', async () => {
    const resolvers: Array<(v: unknown) => void> = [];
    const g = installGoogle({
      fetchImpl: (req) =>
        new Promise((resolve) =>
          resolvers.push(() => resolve({ ids: [req.input] })),
        ),
    });
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    act(() => result.current.query('aaa'));
    await flush();
    act(() => result.current.query('bbb'));
    await flush();
    expect(g.fetchSuggestions).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolvers[1](undefined);
      await Promise.resolve();
    });
    await act(async () => {
      resolvers[0](undefined);
      await Promise.resolve();
    });
    expect(result.current.suggestions.map((s) => s.placeId)).toEqual(['bbb']);
  });

  it('fails quietly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installGoogle({ rejectImport: true });
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    act(() => result.current.query('1600'));
    await flush();
    act(() => result.current.query('1600 A'));
    await flush();
    expect(result.current.available).toBe(false);
    expect(result.current.suggestions).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('request failure disables places', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = installGoogle({ fetchImpl: async () => { throw new Error('PERMISSION_DENIED'); } });
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    await flush();
    expect(result.current.available).toBe(true);
    act(() => result.current.query('1600'));
    await flush();
    expect(result.current.available).toBe(false);
    act(() => result.current.query('1600 A'));
    await flush();
    expect(g.fetchSuggestions).toHaveBeenCalledTimes(1);
  });

  it('google auth failure disables places', async () => {
    installGoogle();
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    await flush();
    expect(result.current.available).toBe(true);
    act(() => (window as any).gm_authFailure());
    expect(result.current.available).toBe(false);
  });

  it('disabled without key', async () => {
    delete (window as any).__GOOGLE_MAPS_API_KEY__;
    const g = installGoogle();
    const { result } = renderHook(() => usePlacesAutocomplete({ country: 'US', enabled: true }));
    act(() => result.current.query('1600'));
    await flush();
    expect(result.current.available).toBe(false);
    expect(g.importLibrary).not.toHaveBeenCalled();
  });
});

describe('resolveMapsKey', () => {
  afterEach(() => {
    delete (window as any).__GOOGLE_MAPS_API_KEY__;
  });
  it('prefers the window key, then the prop', () => {
    expect(resolveMapsKey('prop')).toBe('prop');
    (window as any).__GOOGLE_MAPS_API_KEY__ = 'win';
    expect(resolveMapsKey('prop')).toBe('win');
    delete (window as any).__GOOGLE_MAPS_API_KEY__;
    expect(resolveMapsKey()).toBe('');
  });
});
