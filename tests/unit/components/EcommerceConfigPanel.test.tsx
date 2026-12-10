// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import * as apiClient from '@/lib/api/client';
import EcommerceConfigPanel from '@/components/settings/EcommerceConfigPanel';

const APP_URL = 'https://shopify-helper.example.com';

function baseInitial(authMode: 'app' | 'token' = 'token') {
  return {
    hasConfig: false,
    provider: 'SHOPIFY' as const,
    fulfillmentMode: 'merged' as const,
    shopify: { shopDomain: '', apiVersion: '2025-01', disableNotifications: true, clientId: '', authMode },
    woo: { siteUrl: '', apiVersion: 'wc/v3' },
    picocart: { baseUrl: '', apiVersion: '2024-01' },
  };
}

function postFromApp(data: unknown, origin: string) {
  window.dispatchEvent(new MessageEvent('message', { data, origin }));
}

describe('EcommerceConfigPanel Shopify connect', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a Connect button when a connect app URL is provided', () => {
    render(<EcommerceConfigPanel initial={baseInitial()} shopifyConnectAppUrl={APP_URL} />);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  });

  it('hides the Connect button when no connect app URL is provided', () => {
    render(<EcommerceConfigPanel initial={baseInitial()} shopifyConnectAppUrl="" />);
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('fills Shop Domain and Access Token from a valid postMessage', async () => {
    render(<EcommerceConfigPanel initial={baseInitial()} shopifyConnectAppUrl={APP_URL} />);
    postFromApp(
      { source: 'autonnel-shopify-connect', shop: 'demo.myshopify.com', accessToken: 'shpat_demo123', scope: 'read_products' },
      APP_URL,
    );
    await waitFor(() => {
      expect((screen.getByLabelText('Shop Domain') as HTMLInputElement).value).toBe('demo.myshopify.com');
      expect((screen.getByLabelText('Access Token') as HTMLInputElement).value).toBe('shpat_demo123');
    });
  });

  it('ignores a message from the wrong origin', async () => {
    render(<EcommerceConfigPanel initial={baseInitial()} shopifyConnectAppUrl={APP_URL} />);
    postFromApp(
      { source: 'autonnel-shopify-connect', shop: 'evil.myshopify.com', accessToken: 'shpat_evil', scope: '' },
      'https://evil.com',
    );
    await new Promise((r) => setTimeout(r, 30));
    expect((screen.getByLabelText('Access Token') as HTMLInputElement).value).toBe('');
  });

  it('ignores a message with the wrong source', async () => {
    render(<EcommerceConfigPanel initial={baseInitial()} shopifyConnectAppUrl={APP_URL} />);
    postFromApp(
      { source: 'something-else', shop: 'x.myshopify.com', accessToken: 'shpat_x', scope: '' },
      APP_URL,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect((screen.getByLabelText('Access Token') as HTMLInputElement).value).toBe('');
  });
});

describe('EcommerceConfigPanel Shopify authentication', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sends only the client ID and secret in Dev Dashboard app mode', async () => {
    const apiCall = vi.spyOn(apiClient, 'apiCall').mockResolvedValue({} as never);
    render(<EcommerceConfigPanel initial={baseInitial('app')} shopifyConnectAppUrl="" />);
    expect(screen.queryByLabelText('Access Token')).toBeNull();
    fireEvent.change(screen.getByLabelText('Shop Domain'), { target: { value: 'demo.myshopify.com' } });
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'cid_1' } });
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'shpss_1' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('PUT /api/ecommerce/config', expect.anything()));
    const body = apiCall.mock.calls.find(([route]) => route === 'PUT /api/ecommerce/config')![1] as { credentials: Record<string, unknown> };
    expect(body.credentials).toMatchObject({ shopDomain: 'demo.myshopify.com', clientId: 'cid_1', clientSecret: 'shpss_1' });
    expect(body.credentials).not.toHaveProperty('accessToken');
  });

  it('sends only the access token after switching to token mode', async () => {
    const apiCall = vi.spyOn(apiClient, 'apiCall').mockResolvedValue({} as never);
    render(<EcommerceConfigPanel initial={baseInitial('app')} shopifyConnectAppUrl="" />);
    fireEvent.click(screen.getByLabelText(/^Access token/));
    fireEvent.change(screen.getByLabelText('Shop Domain'), { target: { value: 'demo.myshopify.com' } });
    fireEvent.change(screen.getByLabelText('Access Token'), { target: { value: 'shpat_legacy' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('PUT /api/ecommerce/config', expect.anything()));
    const body = apiCall.mock.calls.find(([route]) => route === 'PUT /api/ecommerce/config')![1] as { credentials: Record<string, unknown> };
    expect(body.credentials).toMatchObject({ accessToken: 'shpat_legacy' });
    expect(body.credentials).not.toHaveProperty('clientId');
    expect(body.credentials).not.toHaveProperty('clientSecret');
  });
});
