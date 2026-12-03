import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import NotificationMethodPanel from './NotificationMethodPanel';

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcd1234';

beforeEach(() => {
  apiCall.mockReset();
  apiCall.mockImplementation(async (key: string, input: { channel?: { type: string } } | null) => {
    if (key === 'PUT /api/account/notification-channel') return { channel: { type: 'feishu', webhookUrl: '••••1234', hasSecret: true } };
    if (key === 'POST /api/account/notification-channel/test') return input?.channel?.type === 'slack' ? { ok: false, error: 'HTTP 404' } : { ok: true };
    return { channel: null };
  });
});

describe('NotificationMethodPanel', () => {
  it('saves a signed Feishu bot and shows it masked', async () => {
    render(<NotificationMethodPanel initial={null} />);
    fireEvent.change(screen.getByLabelText('Webhook address'), { target: { value: FEISHU } });
    fireEvent.change(screen.getByLabelText('Signing secret (optional)'), { target: { value: 'sig' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(apiCall).toHaveBeenCalledWith('PUT /api/account/notification-channel', { channel: { type: 'feishu', webhookUrl: FEISHU, secret: 'sig' } }),
    );
    expect((await screen.findByTestId('notification-method-saved')).textContent).toBe('Feishu bot ••••1234, signed');
  });

  it('tests the form values and shows a failure', async () => {
    render(<NotificationMethodPanel initial={null} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Slack' }));
    fireEvent.change(screen.getByLabelText('Webhook address'), { target: { value: 'https://hooks.slack.com/s/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    expect(await screen.findByText('The test failed: HTTP 404')).toBeTruthy();
  });

  it('shows the saved email, tests it and removes it', async () => {
    render(<NotificationMethodPanel initial={{ type: 'email', address: 'me@b.co' }} />);
    expect(screen.getByTestId('notification-method-saved').textContent).toBe('Email to me@b.co');
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    expect(await screen.findByText('Test sent. Check that it arrived.')).toBeTruthy();
    expect(apiCall).toHaveBeenCalledWith('POST /api/account/notification-channel/test', null);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByLabelText('Email address')).toBeTruthy();
  });
});
