import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import { ApiCallError } from '@/lib/api/client';
import { UnlockDialog } from './UnlockDialog';

beforeEach(() => {
  apiCall.mockReset();
});

describe('UnlockDialog', () => {
  it('posts the code and reports success', async () => {
    apiCall.mockResolvedValue({ ok: true });
    const onUnlocked = vi.fn();
    render(<UnlockDialog pageId="p1" onClose={() => {}} onUnlocked={onUnlocked} />);
    fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalled());
    expect(apiCall).toHaveBeenCalledWith('POST /api/page/:pageId/unlock', { code: '123456' }, { params: { pageId: 'p1' } });
  });

  it('shows the server message on a wrong code', async () => {
    apiCall.mockImplementation(async () => { throw new ApiCallError(400, 'Invalid code.', { code: 'INVALID_CODE' }); });
    render(<UnlockDialog pageId="p1" onClose={() => {}} onUnlocked={() => {}} />);
    fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Invalid code.')).toBeTruthy();
  });
});
