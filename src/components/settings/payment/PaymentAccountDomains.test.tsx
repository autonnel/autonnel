import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn(), confirm: vi.fn() }));
vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import { useState } from 'react';
import { ApiCallError } from '@/lib/api/client';
import type { AccountDomainDto } from '@/contracts/site-config';
import PaymentAccountDomains from './PaymentAccountDomains';

const siteField = [{ key: 'siteId', label: 'Site ID' }];
const domain = (id: string, extra: Partial<AccountDomainDto> = {}): AccountDomainDto => ({
  id,
  host: `${id}.test`,
  binding: null,
  hasOtherActivePayment: true,
  ...extra,
});
const boundTo = (accountId: string, accountName: string, settings: Record<string, string> = {}) => ({ accountId, accountName, settings });

function Harness(props: Partial<React.ComponentProps<typeof PaymentAccountDomains>> & { initial: AccountDomainDto[] }) {
  const { initial, ...rest } = props;
  const [domains, setDomains] = useState(initial);
  return (
    <PaymentAccountDomains
      accountId="acc1"
      accountName="Main"
      accountActive
      provider="PHOTONPAY"
      bindingFields={siteField}
      prefill={{}}
      canEdit
      {...rest}
      domains={domains}
      onChange={setDomains}
    />
  );
}

const put = (id: string, accountId: string | null, settings: Record<string, string>) => [
  'PUT /api/settings/domains/:id/payment',
  { provider: 'PHOTONPAY', accountId, settings },
  { params: { id } },
];
const pick = (id: string) => fireEvent.change(screen.getByLabelText('Add a domain'), { target: { value: id } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => {
  h.apiCall.mockReset().mockResolvedValue({});
  h.confirm.mockReset().mockReturnValue(true);
  vi.stubGlobal('confirm', h.confirm);
});

describe('PaymentAccountDomains', () => {
  it('binds a free domain once its required field is filled', async () => {
    render(<Harness initial={[domain('a')]} />);
    pick('a');
    expect(button('Bind').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: ' S-1 ' } });
    fireEvent.click(button('Bind'));
    const row = await screen.findByTestId('account-domain-a');
    expect((within(row).getByLabelText('Site ID') as HTMLInputElement).value).toBe('S-1');
    expect(h.apiCall.mock.calls).toEqual([put('a', 'acc1', { siteId: 'S-1' })]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('prefills the legacy value', () => {
    render(<Harness initial={[domain('a')]} prefill={{ siteId: 'legacy' }} />);
    pick('a');
    expect((screen.getByLabelText('Site ID') as HTMLInputElement).value).toBe('legacy');
  });

  it('asks before replacing another account and sends nothing on cancel', async () => {
    h.confirm.mockReturnValueOnce(false);
    render(<Harness initial={[domain('a', { binding: boundTo('old', 'Old one') })]} bindingFields={[]} />);
    expect(screen.getByRole('option', { name: 'a.test (uses Old one)' })).toBeTruthy();
    pick('a');
    fireEvent.click(button('Bind'));
    expect(h.confirm.mock.calls[0][0]).toContain('Replace Old one with Main on a.test?');
    expect(h.apiCall).not.toHaveBeenCalled();
    fireEvent.click(button('Bind'));
    await screen.findByTestId('account-domain-a');
    expect(h.apiCall.mock.calls).toEqual([put('a', 'acc1', {})]);
  });

  it('saves a changed field on a bound domain', async () => {
    render(<Harness initial={[domain('a', { binding: boundTo('acc1', 'Main', { siteId: 'S-1' }) })]} />);
    expect(button('Save a.test').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: '' } });
    expect(button('Save a.test').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: 'S-2' } });
    fireEvent.click(button('Save a.test'));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(h.apiCall.mock.calls).toEqual([put('a', 'acc1', { siteId: 'S-2' })]);
  });

  it('warns when unbinding leaves the domain without payments', async () => {
    render(<Harness initial={[domain('a', { binding: boundTo('acc1', 'Main'), hasOtherActivePayment: false })]} bindingFields={[]} />);
    expect(screen.queryByRole('button', { name: 'Save a.test' })).toBeNull();
    fireEvent.click(button('Unbind a.test'));
    expect(h.confirm.mock.calls[0][0]).toContain('a.test will not be able to take payments');
    await waitFor(() => expect(screen.queryByTestId('account-domain-a')).toBeNull());
    expect(h.apiCall.mock.calls).toEqual([put('a', null, {})]);
    expect(screen.getByRole('option', { name: 'a.test' })).toBeTruthy();
  });

  it('does not warn about payments when another provider remains, and cancel keeps the binding', () => {
    h.confirm.mockReturnValue(false);
    render(<Harness initial={[domain('a', { binding: boundTo('acc1', 'Main') })]} bindingFields={[]} />);
    fireEvent.click(button('Unbind a.test'));
    expect(h.confirm.mock.calls[0][0]).not.toContain('will not be able to take payments');
    expect(h.apiCall).not.toHaveBeenCalled();
    expect(screen.getByTestId('account-domain-a')).toBeTruthy();
  });

  it('shows a failed save and keeps the list unchanged', async () => {
    h.apiCall.mockRejectedValue(new ApiCallError(422, 'ACCOUNT_INACTIVE', { error: 'ACCOUNT_INACTIVE' }));
    render(<Harness initial={[domain('a')]} bindingFields={[]} />);
    pick('a');
    fireEvent.click(button('Bind'));
    expect(await screen.findByText(/This account is inactive/)).toBeTruthy();
    expect(screen.queryByTestId('account-domain-a')).toBeNull();
  });

  it('only allows unbinding on an inactive account', () => {
    render(<Harness accountActive={false} initial={[domain('a', { binding: boundTo('acc1', 'Main', { siteId: 'S-1' }) }), domain('b')]} />);
    expect(screen.queryByLabelText('Add a domain')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save a.test' })).toBeNull();
    expect((screen.getByLabelText('Site ID') as HTMLInputElement).disabled).toBe(true);
    expect(button('Unbind a.test')).toBeTruthy();
  });

  it('is read-only without the payment settings permission', () => {
    render(<Harness canEdit={false} initial={[domain('a', { binding: boundTo('acc1', 'Main', { siteId: 'S-1' }) })]} />);
    expect(screen.getByText('a.test')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByLabelText('Add a domain')).toBeNull();
  });
});
