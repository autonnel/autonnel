import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import NewAdsPlatformModal from './NewAdsPlatformModal';

const fb = {
  id: 'FACEBOOK',
  label: 'Facebook (Conversions API)',
  mode: 'token' as const,
  fields: [{ key: 'pixelId', label: 'Pixel ID' }, { key: 'accessToken', label: 'Access Token' }],
};
const tiktok = { id: 'TIKTOK', label: 'TikTok (Events API)', mode: 'token' as const, fields: [{ key: 'pixelCode', label: 'Pixel Code' }] };

function open(platforms: React.ComponentProps<typeof NewAdsPlatformModal>['platforms']) {
  render(<NewAdsPlatformModal platforms={platforms} />);
  fireEvent(window, new CustomEvent('autonnel:ads-new-open'));
}

describe('NewAdsPlatformModal', () => {
  it('defaults to OAuth when the platform has OAuth options, with links to the authorize routes', () => {
    open([
      { ...fb, oauthConfigurable: true, oauthOptions: [
        { kind: 'relay', label: 'Use our app', href: '/api/ads/oauth/meta/authorize?mode=relay&return=marketing' },
        { kind: 'own', label: 'Use your own app', href: '/api/ads/oauth/meta/authorize?return=marketing' },
      ] },
      tiktok,
    ]);
    expect(screen.getByRole('tab', { name: 'OAuth (ad account)' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('link', { name: 'Use our app' }).getAttribute('href')).toBe('/api/ads/oauth/meta/authorize?mode=relay&return=marketing');
    expect(screen.getByRole('link', { name: 'Use your own app' }).getAttribute('href')).toBe('/api/ads/oauth/meta/authorize?return=marketing');
    expect(screen.queryByText('Pixel ID')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect platform' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Pixel + token' }));
    expect(screen.getByText('Pixel ID')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Use our app' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect platform' })).toBeTruthy();
  });

  it('shows only the token form, plus a settings hint, when OAuth is supported but not set up', () => {
    open([{ ...tiktok, oauthConfigurable: true, oauthOptions: [] }]);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('Pixel Code')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings → Ads' }).getAttribute('href')).toBe('/settings/ads');
  });

  it('shows no OAuth UI at all for users without ads settings access', () => {
    open([{ ...fb, oauthConfigurable: false, oauthOptions: [] }]);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Settings → Ads' })).toBeNull();
    expect(screen.getByText('Pixel ID')).toBeTruthy();
  });

  it('switches back to the OAuth default when changing platform', () => {
    open([
      { ...tiktok, oauthOptions: [] },
      { ...fb, oauthOptions: [{ kind: 'relay', label: 'Use our app', href: '/r' }] },
    ]);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'FACEBOOK' } });
    expect(screen.getByRole('link', { name: 'Use our app' })).toBeTruthy();
  });
});
