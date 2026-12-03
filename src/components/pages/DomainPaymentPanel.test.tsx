import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import { ApiCallError } from '@/lib/api/client';
import DomainPaymentPanel, { NO_BINDING_BANNER } from './DomainPaymentPanel';
import type { DomainPaymentDto, DomainPaymentProviderDto } from '@/contracts/site-config';

const photon = (extra: Partial<DomainPaymentProviderDto> = {}): DomainPaymentProviderDto => ({
  provider: 'PHOTONPAY',
  displayName: 'PhotonPay Cashier',
  bindingFields: [{ key: 'siteId', label: 'Site ID', hint: 'Payments > Site Management' }],
  binding: null,
  accounts: [
    { id: 'pp1', name: 'Photon main', isActive: true, prefill: { siteId: 'legacy-site' } },
    { id: 'pp2', name: 'Photon spare', isActive: true, prefill: {} },
  ],
  ...extra,
});
const stripe = (extra: Partial<DomainPaymentProviderDto> = {}): DomainPaymentProviderDto => ({
  provider: 'STRIPE',
  displayName: 'Stripe',
  bindingFields: [],
  binding: null,
  accounts: [{ id: 'st1', name: 'Stripe main', isActive: true, prefill: {} }],
  ...extra,
});
const view = (...providers: DomainPaymentProviderDto[]): DomainPaymentDto => ({ domainId: 'd1', providers });

const asSelect = (el: HTMLElement) => el as unknown as HTMLSelectElement;
const row = (provider: string) => screen.getByTestId(`payment-row-${provider}`).closest('div.bg-ds-card, [class*="rounded"]') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DomainPaymentPanel', () => {
  it('shows the banner and one row per provider when nothing is bound', () => {
    render(<DomainPaymentPanel view={view(photon(), stripe())} canEdit />);
    expect(screen.getByText(NO_BINDING_BANNER)).toBeTruthy();
    expect(screen.getByTestId('payment-row-PHOTONPAY')).toBeTruthy();
    expect(screen.getByTestId('payment-row-STRIPE')).toBeTruthy();
    const select = asSelect(screen.getByLabelText('Account', { selector: '#payment-account-photonpay' }));
    expect([...select.options].map((o) => o.textContent)).toEqual(['Not bound', 'Photon main', 'Photon spare']);
    expect(screen.queryByLabelText('Site ID')).toBeNull();
  });

  it('prefills the legacy siteId and saves the binding', async () => {
    const bound = photon({ binding: { accountId: 'pp1', accountName: 'Photon main', accountActive: true, settings: { siteId: 'legacy-site' } } });
    h.apiCall.mockResolvedValue(view(bound, stripe()));
    render(<DomainPaymentPanel view={view(photon(), stripe())} canEdit />);
    fireEvent.change(screen.getByLabelText('Account', { selector: '#payment-account-photonpay' }), { target: { value: 'pp1' } });
    const site = screen.getByLabelText('Site ID') as HTMLInputElement;
    expect(site.value).toBe('legacy-site');
    expect(site.required).toBe(true);
    fireEvent.click(within(row('PHOTONPAY')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(h.apiCall).toHaveBeenCalledWith(
      'PUT /api/settings/domains/:id/payment',
      { provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'legacy-site' } },
      { params: { id: 'd1' } },
    );
    expect(screen.queryByText(NO_BINDING_BANNER)).toBeNull();
    expect(within(row('PHOTONPAY')).getByText('Bound')).toBeTruthy();
  });

  it('disables Save while a required binding field is empty', () => {
    render(<DomainPaymentPanel view={view(photon())} canEdit />);
    fireEvent.change(screen.getByLabelText('Account', { selector: '#payment-account-photonpay' }), { target: { value: 'pp2' } });
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: 'S-9' } });
    expect(save.disabled).toBe(false);
  });

  it('shows the field label for a MISSING_FIELD error', async () => {
    h.apiCall.mockRejectedValue(new ApiCallError(422, 'MISSING_FIELD', { error: 'MISSING_FIELD', field: 'siteId' }));
    render(<DomainPaymentPanel view={view(photon())} canEdit />);
    fireEvent.change(screen.getByLabelText('Account', { selector: '#payment-account-photonpay' }), { target: { value: 'pp1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Site ID is required')).toBeTruthy());
  });

  it('unbinds by choosing Not bound', async () => {
    const bound = stripe({ binding: { accountId: 'st1', accountName: 'Stripe main', accountActive: true, settings: {} } });
    h.apiCall.mockResolvedValue(view(stripe()));
    render(<DomainPaymentPanel view={view(bound)} canEdit />);
    expect(screen.queryByText(NO_BINDING_BANNER)).toBeNull();
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText(NO_BINDING_BANNER)).toBeTruthy());
    expect(h.apiCall).toHaveBeenCalledWith('PUT /api/settings/domains/:id/payment', { provider: 'STRIPE', accountId: null, settings: {} }, { params: { id: 'd1' } });
  });

  it('warns when the bound account is inactive', () => {
    const bound = stripe({
      binding: { accountId: 'st0', accountName: 'Old', accountActive: false, settings: {} },
      accounts: [{ id: 'st0', name: 'Old', isActive: false, prefill: {} }],
    });
    render(<DomainPaymentPanel view={view(bound)} canEdit />);
    expect(screen.getByText('Account inactive')).toBeTruthy();
    expect(screen.getByText('The bound account is inactive, so Stripe does not take payments on this domain.')).toBeTruthy();
    expect(asSelect(screen.getByLabelText('Account')).selectedOptions[0].textContent).toBe('Old (inactive)');
  });

  it('is read-only without SETTINGS_PAYMENT', () => {
    const bound = photon({ binding: { accountId: 'pp1', accountName: 'Photon main', accountActive: true, settings: { siteId: 'S-1' } } });
    render(<DomainPaymentPanel view={view(bound)} canEdit={false} />);
    expect(asSelect(screen.getByLabelText('Account')).disabled).toBe(true);
    expect((screen.getByLabelText('Site ID') as HTMLInputElement).value).toBe('S-1');
    expect((screen.getByLabelText('Site ID') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
