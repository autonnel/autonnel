import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Puck } from '@puckeditor/core';
import { withPageCurrencyField } from './PageCurrencyField';

afterEach(() => vi.unstubAllGlobals());

describe('page currency field', () => {
  it('looks like the built-in selects, lists the store currencies and saves the choice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ regions: [{ currencyCode: 'USD' }, { currencyCode: 'EUR' }] })));
    const onChange = vi.fn();
    const config = withPageCurrencyField({
      components: {},
      root: { fields: { language: { type: 'select', label: 'Page Language', options: [{ label: 'Deutsch', value: 'de' }] } } },
    });
    render(
      <Puck config={config} data={{ content: [], root: { props: { language: 'de', currency: '' } } } as any} onChange={onChange} iframe={{ enabled: false }}>
        <Puck.Fields />
      </Puck>,
    );

    const currency = (await screen.findByLabelText('Page Currency')) as unknown as HTMLSelectElement;
    const language = screen.getByLabelText('Page Language');
    expect(currency.className).toBe(language.className);
    expect(screen.getByText('Page Currency').className).toBe(screen.getByText('Page Language').className);

    await waitFor(() => expect([...currency.options].map((o) => o.getAttribute('label'))).toEqual(['Store default', 'USD', 'EUR']));
    fireEvent.change(currency, { target: { value: JSON.stringify({ value: 'EUR' }) } });
    await waitFor(() => expect(onChange.mock.lastCall?.[0].root.props.currency).toBe('EUR'));
    expect(currency.value).toBe(JSON.stringify({ value: 'EUR' }));
  });
});
