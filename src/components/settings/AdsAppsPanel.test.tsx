import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import AdsAppsPanel from './AdsAppsPanel';
import type { AdsAppPlatformWire } from '@/contracts/settings';

function platform(overrides: Partial<AdsAppPlatformWire> = {}): AdsAppPlatformWire {
  return {
    platform: 'META',
    label: 'Meta Ads',
    hasConfig: false,
    clientIdMasked: '',
    hasDeveloperToken: false,
    relayEnabled: true,
    connections: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AdsAppsPanel - relay visibility', () => {
  it('renders "Use our app" when relayEnabled is true', () => {
    render(<AdsAppsPanel initial={{ platforms: [platform({ platform: 'META', relayEnabled: true })] }} />);
    expect(screen.getByText('Use our app')).toBeTruthy();
  });

  it('shows the relay button for TikTok once the relay serves it', () => {
    render(<AdsAppsPanel initial={{ platforms: [platform({ platform: 'TIKTOK', label: 'TikTok Ads', relayEnabled: true })] }} />);
    expect(screen.getByText('Use our app')).toBeTruthy();
  });

  it('hides the relay button for Bing and states the reporting limitation verbatim', () => {
    render(
      <AdsAppsPanel
        initial={{ platforms: [platform({ platform: 'BING_ADS', label: 'Bing Ads', relayEnabled: false })] }}
      />,
    );
    expect(screen.queryByText('Use our app')).toBeNull();
    expect(
      screen.getByText(
        'No hosted relay is available for Bing Ads. Bing Ads supports conversion postbacks only; spend and click reporting is not available.',
      ),
    ).toBeTruthy();
  });
});

describe('AdsAppsPanel - Edit then Save', () => {
  it('does not send clientId when only the secret was changed, and the stored id survives', async () => {
    const configured = platform({ platform: 'META', hasConfig: true, clientIdMasked: '••••1234' });
    h.apiCall.mockResolvedValue({
      platforms: [{ ...configured, hasConfig: true, clientIdMasked: '••••1234' }],
    });

    render(<AdsAppsPanel initial={{ platforms: [configured] }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Client Secret'), { target: { value: 'rotated-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(h.apiCall).toHaveBeenCalled());
    const [, body] = h.apiCall.mock.calls[0] as [string, Record<string, unknown>];
    expect(body).not.toHaveProperty('clientId');
    expect(body.clientSecret).toBe('rotated-secret');

    // Back on the summary card, the client id shown is still the original one -- not blanked out.
    await waitFor(() => expect(screen.getByText('••••1234')).toBeTruthy());
  });

  it('includes clientId in the PUT body only when the user actually typed a new value', async () => {
    const configured = platform({ platform: 'META', hasConfig: true, clientIdMasked: '••••1234' });
    h.apiCall.mockResolvedValue({
      platforms: [{ ...configured, clientIdMasked: '••••9999' }],
    });

    render(<AdsAppsPanel initial={{ platforms: [configured] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'new-client-id-9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(h.apiCall).toHaveBeenCalled());
    const [, body] = h.apiCall.mock.calls[0] as [string, Record<string, unknown>];
    expect(body.clientId).toBe('new-client-id-9999');
  });

  it('shows a truthful placeholder for the stored client id instead of a blank field', () => {
    const configured = platform({ platform: 'META', hasConfig: true, clientIdMasked: '••••1234' });
    render(<AdsAppsPanel initial={{ platforms: [configured] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const input = screen.getByLabelText('Client ID') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toContain('••••1234');
  });
});

describe('AdsAppsPanel - connected accounts', () => {
  const conn = (id: string) => ({ id, externalAccountId: id, displayName: `Account ${id}`, status: 'ACTIVE', reportingTimezone: null, credentialKind: 'OAUTH' as const });

  it('shows only the number of connected accounts, not each account', () => {
    render(<AdsAppsPanel initial={{ platforms: [platform({ connections: [conn('1'), conn('2'), conn('3')] })] }} />);
    expect(screen.getByText('3 accounts connected.')).toBeTruthy();
    expect(screen.queryByText('Account 1')).toBeNull();
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
  });

  it('notes how many connections are conversions only', () => {
    const token = { ...conn('t'), credentialKind: 'TOKEN' as const };
    render(<AdsAppsPanel initial={{ platforms: [platform({ connections: [conn('1'), token] })] }} />);
    expect(screen.getByText('1 of them conversions only (no insights sync).')).toBeTruthy();
  });

  it('uses the singular for one account and an empty-state line for none', () => {
    const { unmount } = render(<AdsAppsPanel initial={{ platforms: [platform({ connections: [conn('1')] })] }} />);
    expect(screen.getByText('1 account connected.')).toBeTruthy();
    unmount();
    render(<AdsAppsPanel initial={{ platforms: [platform()] }} />);
    expect(screen.getByText('No accounts connected yet.')).toBeTruthy();
  });
});
