import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, renderHook, waitFor, act } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import DomainMultiSelect, { toggleDomain, defaultDomainSelection, defaultSelectedHost, pickDefaultDomain, useCreateDomainSelection } from './DomainMultiSelect';

const DOMAINS = [
  { id: 'd1', host: 'a.example.com', isPrimary: false },
  { id: 'd2', host: 'b.example.com', isPrimary: true },
  { id: 'd3', host: 'c.example.com', isPrimary: false },
];

describe('DomainMultiSelect helpers', () => {
  it('toggles ids in and out keeping order', () => {
    expect(toggleDomain(['d1'], 'd3')).toEqual(['d1', 'd3']);
    expect(toggleDomain(['d1', 'd3'], 'd1')).toEqual(['d3']);
  });

  it('pre-selects the primary domain only', () => {
    expect(defaultDomainSelection(DOMAINS)).toEqual(['d2']);
    expect(defaultDomainSelection([])).toEqual([]);
  });

  it('picks the primary host when selected, else the first selected', () => {
    expect(defaultSelectedHost(DOMAINS, ['d3', 'd2'])).toBe('b.example.com');
    expect(defaultSelectedHost(DOMAINS, ['d3', 'd1'])).toBe('c.example.com');
    expect(defaultSelectedHost(DOMAINS, [])).toBeNull();
    expect(defaultSelectedHost(DOMAINS, ['gone'])).toBeNull();
  });

  it('prefers a chosen default host while it stays selected', () => {
    expect(defaultSelectedHost(DOMAINS, ['d3', 'd2'], 'd3')).toBe('c.example.com');
    expect(defaultSelectedHost(DOMAINS, ['d1', 'd2'], 'd3')).toBe('b.example.com');
  });
});

describe('pickDefaultDomain', () => {
  it('keeps the current default while it is selected', () => {
    expect(pickDefaultDomain(DOMAINS, ['d1', 'd2', 'd3'], 'd3')).toBe('d3');
  });

  it('falls back to the primary domain when the current default is unselected or unset', () => {
    expect(pickDefaultDomain(DOMAINS, ['d1', 'd2'], 'd3')).toBe('d2');
    expect(pickDefaultDomain(DOMAINS, ['d3', 'd2'], null)).toBe('d2');
  });

  it('falls back to the earliest selected domain without the primary', () => {
    expect(pickDefaultDomain(DOMAINS, ['d3', 'd1'], 'd2')).toBe('d3');
  });

  it('returns null without a selection and ignores unknown ids', () => {
    expect(pickDefaultDomain(DOMAINS, [], 'd1')).toBeNull();
    expect(pickDefaultDomain(DOMAINS, ['gone'], 'gone')).toBeNull();
  });
});

describe('DomainMultiSelect', () => {
  it('renders one checkbox per domain with the selection checked', () => {
    render(<DomainMultiSelect domains={DOMAINS} value={['d2']} onChange={() => {}} />);
    expect((screen.getByLabelText('b.example.com') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('a.example.com') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('Fallback default')).toBeTruthy();
  });

  it('reports the toggled selection, allowing an empty one', () => {
    const onChange = vi.fn();
    render(<DomainMultiSelect domains={DOMAINS} value={['d2']} onChange={onChange} />);
    fireEvent.click(screen.getByLabelText('b.example.com'));
    expect(onChange).toHaveBeenCalledWith([]);
    fireEvent.click(screen.getByLabelText('c.example.com'));
    expect(onChange).toHaveBeenLastCalledWith(['d2', 'd3']);
  });

  it('shows no default radios unless onDefaultChange is given', () => {
    render(<DomainMultiSelect domains={DOMAINS} value={['d1', 'd2']} onChange={() => {}} />);
    expect(screen.queryByText('Default')).toBeNull();
  });

  it('shows a Default radio on selected domains only, pre-selecting the rule default', () => {
    render(<DomainMultiSelect domains={DOMAINS} value={['d1', 'd2']} onChange={() => {}} defaultId={null} onDefaultChange={() => {}} />);
    expect(screen.getAllByText('Default')).toHaveLength(2);
    expect(screen.queryByLabelText('Default: c.example.com')).toBeNull();
    expect((screen.getByLabelText('Default: b.example.com') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Default: a.example.com') as HTMLInputElement).checked).toBe(false);
  });

  it('checks the given default and reports a new pick', () => {
    const onDefaultChange = vi.fn();
    render(<DomainMultiSelect domains={DOMAINS} value={['d1', 'd2']} onChange={() => {}} defaultId="d1" onDefaultChange={onDefaultChange} />);
    expect((screen.getByLabelText('Default: a.example.com') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Default: b.example.com'));
    expect(onDefaultChange).toHaveBeenCalledWith('d2');
  });

  it('links to the Domains tab when there is no domain', () => {
    render(<DomainMultiSelect domains={[]} value={[]} onChange={() => {}} />);
    const link = screen.getByText('Bind a domain') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/pages?tab=domains');
  });
});

describe('useCreateDomainSelection', () => {
  it('leaves both request values undefined until the list loads, then defaults to the primary', async () => {
    let resolve: (rows: unknown) => void = () => {};
    h.apiCall.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const { result } = renderHook(() => useCreateDomainSelection());
    expect(result.current.requestValue).toBeUndefined();
    expect(result.current.defaultRequestValue).toBeUndefined();
    await act(async () => resolve(DOMAINS.map((d) => ({ ...d, pageCount: 0 }))));
    await waitFor(() => expect(result.current.requestValue).toEqual(['d2']));
    expect(result.current.defaultRequestValue).toBe('d2');
    expect(result.current.host).toBe('b.example.com');
  });

  it('follows a chosen default and falls back when it is unchecked', async () => {
    h.apiCall.mockResolvedValueOnce(DOMAINS.map((d) => ({ ...d, pageCount: 0 })));
    const { result } = renderHook(() => useCreateDomainSelection());
    await waitFor(() => expect(result.current.requestValue).toEqual(['d2']));
    act(() => result.current.setSelected(['d2', 'd3']));
    act(() => result.current.setDefaultId('d3'));
    expect(result.current.defaultRequestValue).toBe('d3');
    expect(result.current.host).toBe('c.example.com');
    act(() => result.current.setSelected(['d2']));
    expect(result.current.defaultRequestValue).toBe('d2');
    act(() => result.current.setSelected([]));
    expect(result.current.defaultRequestValue).toBeUndefined();
  });
});

describe('DomainMultiSelect search', () => {
  const MANY = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, host: `shop${i}.example.com`, isPrimary: i === 0 }));

  it('hides the search box for short lists', () => {
    render(<DomainMultiSelect domains={DOMAINS} value={[]} onChange={() => {}} />);
    expect(screen.queryByLabelText('Search domains')).toBeNull();
  });

  it('filters long lists and keeps the selection count', () => {
    render(<DomainMultiSelect domains={MANY} value={['m0', 'm3']} onChange={() => {}} />);
    expect(screen.getByTestId('domain-multiselect-count').textContent).toBe('2 selected');
    fireEvent.change(screen.getByLabelText('Search domains'), { target: { value: 'shop5' } });
    expect(screen.getByLabelText('shop5.example.com')).toBeTruthy();
    expect(screen.queryByLabelText('shop3.example.com')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search domains'), { target: { value: 'nope' } });
    expect(screen.getByText('No domain matches "nope".')).toBeTruthy();
  });
});

describe('DomainMultiSelect initial scroll', () => {
  it('scrolls the list to the first selected domain once, including when the value arrives later', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.selected === undefined ? 0 : DOMAINS.findIndex((d) => this.textContent?.includes(d.host)) * 36;
    });
    const { rerender } = render(<DomainMultiSelect domains={DOMAINS} value={[]} onChange={() => {}} />);
    const list = screen.getByTestId('domain-multiselect').lastElementChild as HTMLElement;
    expect(list.scrollTop).toBe(0);
    rerender(<DomainMultiSelect domains={DOMAINS} value={['d3', 'd2']} onChange={() => {}} />);
    expect(list.scrollTop).toBe(36);
    list.scrollTop = 0;
    rerender(<DomainMultiSelect domains={DOMAINS} value={['d3']} onChange={() => {}} />);
    expect(list.scrollTop).toBe(0);
    spy.mockRestore();
  });
});
