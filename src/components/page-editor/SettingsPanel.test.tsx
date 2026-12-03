import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SettingsPanel, classifySettingsSaveError, orderedHosts, savedFromDomains, slugAndDomainsPatch } from './SettingsPanel';
import type { SettingsPanelProps } from './types';

describe('classifySettingsSaveError', () => {
  it('routes slug conflicts to the slug field', () => {
    const msg = 'Slug "contact-us" is already used on shop.example.com by page "Contact"';
    expect(classifySettingsSaveError(400, msg)).toEqual({ field: 'slug', message: msg });
  });

  it('routes funnel coverage errors to the domains field verbatim', () => {
    const msg = 'Funnel "F": Step "Upsell" must be on every domain of checkout "Checkout"; missing: a.example.com, b.example.com';
    expect(classifySettingsSaveError(400, msg)).toEqual({ field: 'domains', message: msg });
  });

  it('routes the missing-slug error to the slug field', () => {
    expect(classifySettingsSaveError(400, 'Slug is required')).toEqual({ field: 'slug', message: 'Slug is required' });
  });

  it('routes an invalid default domain to the domains field', () => {
    const msg = 'Default domain must be one of the page domains';
    expect(classifySettingsSaveError(400, msg)).toEqual({ field: 'domains', message: msg });
  });

  it('leaves other errors to the generic handler', () => {
    expect(classifySettingsSaveError(500, 'boom')).toBeNull();
    expect(classifySettingsSaveError(400, 'Unknown domain "x"')).toBeNull();
    expect(classifySettingsSaveError(400, 'Name is required')).toBeNull();
  });
});

describe('slugAndDomainsPatch', () => {
  const saved = { slug: 'landing', domainIds: ['d1', 'd2'], defaultDomainId: 'd1' };

  it('sends nothing when slug and domain set are unchanged, in any order', () => {
    expect(slugAndDomainsPatch('landing', ['d2', 'd1'], 'd1', saved)).toEqual({});
  });

  it('sends only the slug when only the slug changes', () => {
    const patch = slugAndDomainsPatch('landing-2', ['d1', 'd2'], 'd1', saved);
    expect(patch).toEqual({ slug: 'landing-2' });
    expect('domainIds' in patch).toBe(false);
  });

  it('sends only domainIds when only the domain set changes, including to empty', () => {
    expect(slugAndDomainsPatch('landing', ['d1'], 'd1', saved)).toEqual({ domainIds: ['d1'] });
    expect(slugAndDomainsPatch('landing', [], null, saved)).toEqual({ domainIds: [] });
    expect(slugAndDomainsPatch('landing', ['d1', 'd3'], 'd1', saved)).toEqual({ domainIds: ['d1', 'd3'] });
  });

  it('sends both when both change', () => {
    expect(slugAndDomainsPatch('landing-2', ['d1'], 'd1', saved)).toEqual({ slug: 'landing-2', domainIds: ['d1'] });
  });

  it('sends defaultDomainId only when the effective default changes', () => {
    expect(slugAndDomainsPatch('landing', ['d1', 'd2'], 'd2', saved)).toEqual({ defaultDomainId: 'd2' });
    const unchanged = slugAndDomainsPatch('landing', ['d1', 'd2', 'd3'], 'd1', saved);
    expect(unchanged).toEqual({ domainIds: ['d1', 'd2', 'd3'] });
    expect('defaultDomainId' in unchanged).toBe(false);
  });

  it('sends the re-derived default when the saved default is detached', () => {
    expect(slugAndDomainsPatch('landing', ['d2'], 'd2', saved)).toEqual({ domainIds: ['d2'], defaultDomainId: 'd2' });
  });

  it('never sends a null default', () => {
    expect('defaultDomainId' in slugAndDomainsPatch('landing', ['d1', 'd2'], null, { ...saved, defaultDomainId: null })).toBe(false);
  });
});

describe('savedFromDomains', () => {
  it('reads ids in order and the default flag', () => {
    expect(
      savedFromDomains('s', [
        { id: 'd1', host: 'a', isPrimary: true, isDefault: false },
        { id: 'd2', host: 'b', isPrimary: false, isDefault: true },
      ]),
    ).toEqual({ slug: 's', domainIds: ['d1', 'd2'], defaultDomainId: 'd2' });
    expect(savedFromDomains('s', [])).toEqual({ slug: 's', domainIds: [], defaultDomainId: null });
  });
});

describe('orderedHosts', () => {
  it('puts the primary domain first and keeps attach order for the rest', () => {
    expect(
      orderedHosts([
        { id: '1', host: 'a.example.com', isPrimary: false },
        { id: '2', host: 'b.example.com', isPrimary: true },
        { id: '3', host: 'c.example.com', isPrimary: false },
      ]),
    ).toEqual(['b.example.com', 'a.example.com', 'c.example.com']);
  });

  it('puts the default domain before the primary one', () => {
    expect(
      orderedHosts([
        { id: '1', host: 'a.example.com', isPrimary: false, isDefault: false },
        { id: '2', host: 'b.example.com', isPrimary: true, isDefault: false },
        { id: '3', host: 'c.example.com', isPrimary: false, isDefault: true },
      ]),
    ).toEqual(['c.example.com', 'b.example.com', 'a.example.com']);
  });
});

describe('SettingsPanel default domain note', () => {
  const DOMAINS = [
    { id: 'd1', host: 'a.example.com', isPrimary: true },
    { id: 'd2', host: 'b.example.com', isPrimary: false },
  ];
  function props(over: Partial<SettingsPanelProps>): SettingsPanelProps {
    return {
      pageName: 'P', setPageName: vi.fn(), slug: 'p', setSlug: vi.fn(), slugError: '', setSlugError: vi.fn(),
      availableDomains: DOMAINS, domainIds: ['d1', 'd2'], setDomainIds: vi.fn(), domainError: '',
      defaultDomainId: 'd1', setDefaultDomainId: vi.fn(), savedDefaultDomainId: 'd1',
      meta: {}, setMeta: vi.fn(), showCustomScripts: false, headContent: '', setHeadContent: vi.fn(),
      bodyScripts: '', setBodyScripts: vi.fn(), settingsSaveState: 'idle', onSave: vi.fn(),
      ...over,
    };
  }

  it('is hidden while the default is unchanged', () => {
    render(<SettingsPanel {...props({})} />);
    expect(screen.queryByTestId('default-domain-note')).toBeNull();
    expect((screen.getByLabelText('Default: a.example.com') as HTMLInputElement).checked).toBe(true);
  });

  it('appears when the default differs from the saved one', () => {
    render(<SettingsPanel {...props({ defaultDomainId: 'd2' })} />);
    expect(screen.getByTestId('default-domain-note').textContent).toBe("Existing images stay on the previous domain's storage.");
  });

  it('is hidden for a page that had no default yet', () => {
    render(<SettingsPanel {...props({ savedDefaultDomainId: null, defaultDomainId: 'd1' })} />);
    expect(screen.queryByTestId('default-domain-note')).toBeNull();
  });
});
