import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import { ApiCallError } from '@/lib/api/client';
import DomainStoragePanel, { buildDomainStorageInput, effectiveStaticBase, toStorageForm } from './DomainStoragePanel';
import type { DomainDto } from '@/contracts/site-config';

const IDENTITY = { storeName: null, logoUrl: null, faviconUrl: null, fromEmail: null, fromName: null, replyTo: null, timeZone: null, noindex: null };
const STORAGE = { endpoint: 'https://r2.example.com', region: 'auto', bucket: 'eu-bucket', accessKeyId: 'AKIA1', secretAccessKey: 'abcd****wxyz', keyPrefix: 'eu' };
const PLAIN: DomainDto = { id: 'd1', domain: 'shop.example.com', isPrimary: true, staticSubdomain: null, storage: null, ...IDENTITY };
const OWN: DomainDto = { ...PLAIN, id: 'd2', domain: 'eu.example.de', staticSubdomain: 'cdn', storage: STORAGE };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('domain storage helpers', () => {
  it('starts with a blank secret field and the toggle reflecting own storage', () => {
    expect(toStorageForm(STORAGE, 'cdn')).toEqual({ staticSubdomain: 'cdn', useOwnStorage: true, fields: { ...STORAGE, secretAccessKey: '' } });
    expect(toStorageForm(null, null).useOwnStorage).toBe(false);
  });

  it('passes the masked secret through when the secret field is blank', () => {
    const input = buildDomainStorageInput(toStorageForm(STORAGE, 'cdn'), STORAGE.secretAccessKey);
    expect(input).toEqual({ staticSubdomain: 'cdn', storage: STORAGE });
  });

  it('sends a typed secret and trims the subdomain to null when blank', () => {
    const form = toStorageForm(STORAGE, null);
    form.fields.secretAccessKey = 'new-secret';
    form.staticSubdomain = '  ';
    expect(buildDomainStorageInput(form, STORAGE.secretAccessKey)).toEqual({ staticSubdomain: null, storage: { ...STORAGE, secretAccessKey: 'new-secret' } });
  });

  it('sends null storage when the toggle is off', () => {
    const form = { ...toStorageForm(STORAGE, 'cdn'), useOwnStorage: false };
    expect(buildDomainStorageInput(form, STORAGE.secretAccessKey)).toEqual({ staticSubdomain: 'cdn', storage: null });
  });

  it('resolves the effective base from the domain, then the global setting, then static', () => {
    expect(effectiveStaticBase('cdn', 'assets', 'eu.example.de')).toBe('https://cdn.example.de');
    expect(effectiveStaticBase('', 'assets', 'eu.example.de')).toBe('https://assets.example.de');
    expect(effectiveStaticBase('', null, 'eu.example.de')).toBe('https://static.example.de');
    expect(effectiveStaticBase('img.cdn.net', null, 'eu.example.de')).toBe('https://img.cdn.net');
  });
});

describe('DomainStoragePanel', () => {
  it('shows the effective value as placeholder and base as hint, fields hidden until toggled', () => {
    render(<DomainStoragePanel domain={PLAIN} globalStaticSubdomain="assets" />);
    const input = screen.getByLabelText('Static subdomain') as HTMLInputElement;
    expect(input.placeholder).toBe('assets');
    expect(screen.getByText('https://assets.example.com')).toBeTruthy();
    expect(screen.queryByLabelText('Bucket')).toBeNull();
    fireEvent.change(input, { target: { value: 'media' } });
    expect(screen.getByText('https://media.example.com')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Use separate storage for this domain'));
    expect(screen.getByLabelText('Bucket')).toBeTruthy();
  });

  it('saves with the masked secret and hands the saved domain back', async () => {
    const saved = { ...OWN, staticSubdomain: 'img' };
    h.apiCall.mockResolvedValueOnce(saved);
    const onSaved = vi.fn();
    render(<DomainStoragePanel domain={OWN} globalStaticSubdomain={null} onSaved={onSaved} />);
    expect((screen.getByLabelText('Bucket') as HTMLInputElement).value).toBe('eu-bucket');
    expect((screen.getByLabelText('Secret Access Key') as HTMLInputElement).placeholder).toBe('Leave blank to keep');
    fireEvent.change(screen.getByLabelText('Static subdomain'), { target: { value: 'img' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(h.apiCall).toHaveBeenCalledWith(
      'PUT /api/settings/domains/:id/storage',
      { staticSubdomain: 'img', storage: STORAGE },
      { params: { id: 'd2' } },
    );
    expect(screen.getByText('Saved')).toBeTruthy();
  });

  it('shows the server error verbatim', async () => {
    const msg = 'Static domain fetch failed: https://cdn.example.de/autonnel-test.txt returned 404';
    h.apiCall.mockRejectedValueOnce(new ApiCallError(400, msg));
    render(<DomainStoragePanel domain={OWN} globalStaticSubdomain={null} onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    expect(await screen.findByText(msg)).toBeTruthy();
  });
});
