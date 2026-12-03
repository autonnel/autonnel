import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import AuthenticatorPanel from './AuthenticatorPanel';

beforeEach(() => {
  apiCall.mockReset();
  apiCall.mockImplementation(async (key: string) => {
    if (key === 'POST /api/account/totp/secret') return { secret: 'ABCDEF', otpauthUrl: 'otpauth://totp/x:y?secret=ABCDEF' };
    return { ok: true };
  });
});

describe('AuthenticatorPanel', () => {
  it('enrolls with a secret and a code', async () => {
    render(<AuthenticatorPanel enrolled={false} enrolledAt={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up authenticator' }));
    expect(await screen.findByText('ABCDEF')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(apiCall).toHaveBeenCalledWith('POST /api/account/totp', { secret: 'ABCDEF', code: '123456' }),
    );
  });

  it('asks for the current code when replacing', async () => {
    render(<AuthenticatorPanel enrolled={true} enrolledAt="2026-11-01T00:00:00.000Z" />);
    expect(screen.getByText('Set up 2026-11-01.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    await screen.findByText('ABCDEF');
    fireEvent.change(screen.getByLabelText('Code from your current app'), { target: { value: '111111' } });
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '222222' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(apiCall).toHaveBeenCalledWith('POST /api/account/totp', { secret: 'ABCDEF', code: '222222', currentCode: '111111' }),
    );
  });
});
