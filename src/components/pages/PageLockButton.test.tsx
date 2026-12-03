import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import { ApiCallError } from '@/lib/api/client';
import PageLockButton from './PageLockButton';

beforeEach(() => {
  apiCall.mockReset();
});

describe('PageLockButton', () => {
  it('locks with one click', async () => {
    apiCall.mockResolvedValue({ lockedAt: '2026-12-01T00:00:00.000Z' });
    const onChange = vi.fn();
    render(<PageLockButton pageId="p1" locked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lock page' }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(apiCall).toHaveBeenCalledWith('POST /api/page/:pageId/lock', null, { params: { pageId: 'p1' } });
  });

  it('links to authenticator setup when not enrolled', async () => {
    apiCall.mockImplementation(async () => { throw new ApiCallError(400, 'Set up your authenticator app first.', { code: 'NOT_ENROLLED' }); });
    render(<PageLockButton pageId="p1" locked={false} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lock page' }));
    const link = await screen.findByRole('link', { name: 'Set up authenticator' });
    expect(link.getAttribute('href')).toBe('/account/security');
  });

  it('flushes pending edits before locking', async () => {
    const order: string[] = [];
    apiCall.mockImplementation(async () => {
      order.push('lock');
      return { lockedAt: 'x' };
    });
    const beforeLock = vi.fn(async () => {
      order.push('flush');
    });
    render(<PageLockButton pageId="p1" locked={false} beforeLock={beforeLock} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lock page' }));
    await waitFor(() => expect(order).toEqual(['flush', 'lock']));
  });

  it('opens the unlock dialog when locked', () => {
    render(<PageLockButton pageId="p1" locked={true} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock page' }));
    expect(screen.getByLabelText('6-digit code')).toBeTruthy();
  });
});
