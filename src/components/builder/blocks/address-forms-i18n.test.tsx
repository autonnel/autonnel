import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageProvider } from '../LanguageContext';
import { ShippingAddressForm } from './ShippingAddressForm';
import { StandaloneShippingForm } from './StandaloneShippingForm';

const render = (lang: string, node: React.ReactElement) =>
  renderToStaticMarkup(<LanguageProvider value={lang}>{node}</LanguageProvider>);

const selectedCountry = (html: string) => html.match(/<option value="([A-Z]{2})" selected="">/)?.[1];

describe('address forms in Polish and Romanian', () => {
  it('Standalone form on a Polish page: Polish labels, PL default, no region field', () => {
    const html = render('pl', <StandaloneShippingForm allowedCountries="PL, RO" puck={{ isEditing: true }} />);
    expect(html).toContain('Ulica i numer domu');
    expect(html).toContain('Kod pocztowy *');
    expect(html).toContain('placeholder="00-001"');
    expect(html).toContain('>Polska</option>');
    expect(html).toContain('>Rumunia</option>');
    expect(html).not.toContain('>Niemcy</option>');
    expect(selectedCountry(html)).toBe('PL');
    expect(html).not.toContain('name="state"');
  });

  it('Standalone form on a Romanian page: required county dropdown', () => {
    const html = render('ro', <StandaloneShippingForm allowedCountries="RO, PL" puck={{ isEditing: true }} />);
    expect(selectedCountry(html)).toBe('RO');
    expect(html).toContain('Județ *');
    expect(html).toMatch(/<select name="state" required=""/);
    expect(html).toContain('Selectează județul');
    expect(html).toContain('<option value="Cluj">Cluj</option>');
  });

  it('Address form with one full-name field', () => {
    const html = render('pl', <ShippingAddressForm nameField="full" showAddress={false} puck={{ isEditing: true }} />);
    expect(html).toContain('Imię i nazwisko *');
    expect(html).toContain('placeholder="Anna Kowalska"');
    expect(html.match(/name="firstName"/g)).toHaveLength(1);
    expect(html).not.toContain('name="lastName"');
    expect(html).toContain('Adres e-mail *');
    expect(html).toContain('placeholder="512 345 678"');
    expect(html).toContain('<option value="PL" selected="">');
  });

  it('keeps the split name fields and the US default on English pages', () => {
    const html = render('en', <ShippingAddressForm puck={{ isEditing: true }} />);
    expect(html).toContain('name="lastName"');
    expect(html).toContain('First Name *');
    expect(selectedCountry(html)).toBe('US');
    expect(html).toContain('Select State');
  });
});
