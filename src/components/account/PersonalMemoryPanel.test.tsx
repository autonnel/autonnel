import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import PersonalMemoryPanel from './PersonalMemoryPanel';

const revision = {
  id: 'r9',
  target: 'core:u1',
  before: '',
  after: 'Show paid first.',
  authorId: 'u1',
  authorName: null,
  authorKind: 'assistant' as const,
  reason: 'asked',
  conversationId: 'c1',
  createdAt: '2026-12-03T10:00:00.000Z',
};
const initial = { memory: { text: 'Show paid first.', updatedAt: null, updatedBy: 'u1' }, revisions: [revision], limit: 1500 };

beforeEach(() => {
  apiCall.mockReset();
  apiCall.mockImplementation(async (_key: string, input: any) => ({
    ...initial,
    memory: { ...initial.memory, text: 'text' in input ? input.text : '' },
  }));
});

describe('PersonalMemoryPanel', () => {
  it('shows the counter against the personal limit and saves', async () => {
    render(<PersonalMemoryPanel initial={initial} />);
    expect(screen.getByTestId('memory-counter').textContent).toBe('16 / 1500');
    fireEvent.change(screen.getByLabelText('Your memory'), { target: { value: 'Answer in Chinese.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('PUT /api/account/memory', { text: 'Answer in Chinese.' }));
  });

  it('restores a revision through the personal route', async () => {
    render(<PersonalMemoryPanel initial={initial} />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('PUT /api/account/memory', { restore: 'r9' }));
    expect(((await screen.findByLabelText('Your memory')) as HTMLTextAreaElement).value).toBe('');
  });
});
