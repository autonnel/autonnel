import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn(), reload: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import AgentAccessPanel from './AgentAccessPanel';
import { ApiCallError } from '@/lib/api/client';
import type { AgentAccessWire } from '@/contracts/settings';

const initial: AgentAccessWire = {
  mcpEnabled: true,
  restEnabled: true,
  instructions: 'House rules',
  toolNotes: { create_page: 'Use a funnel' },
  tools: [
    { group: 'Funnels', name: 'create_funnel', title: 'Create funnel', description: 'Create a funnel.' },
    { group: 'Pages', name: 'create_page', title: 'Create page', description: 'Create a page.' },
    { group: 'Pages', name: 'get_page', title: 'Get page', description: 'Fetch a page.' },
  ],
};

function renderPanel(over: Partial<AgentAccessWire> = {}) {
  return render(<AgentAccessPanel initial={{ ...initial, ...over }} onSaved={h.reload} />);
}

beforeEach(() => {
  h.apiCall.mockReset();
  h.reload.mockReset();
});

describe('AgentAccessPanel', () => {
  it('shows both switches with their state and the saved texts', () => {
    renderPanel();
    expect(screen.getByRole('switch', { name: /MCP/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: /REST/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('General instructions') as HTMLTextAreaElement).value).toBe('House rules');
    expect((screen.getByLabelText('Note for create_page') as HTMLTextAreaElement).value).toBe('Use a funnel');
  });

  it('disables the switch of the only enabled channel', () => {
    renderPanel({ restEnabled: false });
    expect((screen.getByRole('switch', { name: /MCP/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: /REST/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('filters tool rows by name', () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText('Filter tools'), { target: { value: 'get_' } });
    expect(screen.queryByLabelText('Note for create_page')).toBeNull();
    expect(screen.getByLabelText('Note for get_page')).toBeTruthy();
  });

  it('marks tools that have a note', () => {
    renderPanel();
    expect(screen.getByTestId('note-marker-create_page')).toBeTruthy();
    expect(screen.queryByTestId('note-marker-get_page')).toBeNull();
  });

  it('saves the whole config and reloads', async () => {
    h.apiCall.mockResolvedValue(initial);
    renderPanel();
    fireEvent.click(screen.getByRole('switch', { name: /REST/ }));
    fireEvent.change(screen.getByLabelText('Note for get_page'), { target: { value: 'Read first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.apiCall).toHaveBeenCalled());
    expect(h.apiCall).toHaveBeenCalledWith('PUT /api/settings/agent-access', {
      mcpEnabled: true,
      restEnabled: false,
      instructions: 'House rules',
      toolNotes: { create_page: 'Use a funnel', get_page: 'Read first' },
    });
    await waitFor(() => expect(h.reload).toHaveBeenCalled());
  });

  it('shows the server error on a rejected save', async () => {
    h.apiCall.mockRejectedValue(new ApiCallError(400, 'Instructions must be at most 8000 characters'));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Instructions must be at most 8000 characters')).toBeTruthy();
    expect(h.reload).not.toHaveBeenCalled();
  });
});
