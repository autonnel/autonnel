import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall }));

import AgentMemoryPanel from './AgentMemoryPanel';

const revision = {
  id: 'r1',
  target: 'core:store',
  before: 'Reports in EUR.',
  after: 'Reports in USD.',
  authorId: null,
  authorName: null,
  authorKind: 'assistant' as const,
  reason: 'User said reports are in USD',
  conversationId: 'c1',
  createdAt: '2026-12-03T10:00:00.000Z',
};

const baseNote = {
  id: 'n1',
  title: 'Rovina pages',
  summary: 'Hands off',
  body: 'Never touch them.',
  scope: { type: 'funnel', id: 'f1' },
  source: 'assistant',
  stale: false,
  staleReason: null,
  archivedAt: null as string | null,
  lastReadAt: null,
  updatedAt: '2026-12-03T10:00:00.000Z',
};
let notes: Array<typeof baseNote>;
let suggestions: any[];

beforeEach(() => {
  notes = [{ ...baseNote }];
  suggestions = [
    {
      id: 's1',
      authorId: 'u2',
      authorName: 'Member Two',
      conversationId: 'c1',
      op: { kind: 'note.save', title: 'Main funnel', summary: 'SXM', body: 'SXM joint is main.', scope: { type: 'store' } },
      reason: 'They said so',
      status: 'pending',
      decidedBy: null,
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ];
  apiCall.mockReset();
  apiCall.mockImplementation(async (key: string, input: any, opts?: any) => {
    if (key === 'GET /api/settings/agent-memory/notes') {
      const archived = opts?.query?.archived === '1';
      return { notes: notes.filter((n) => (n.archivedAt !== null) === archived), nextCursor: null };
    }
    if (key === 'DELETE /api/settings/agent-memory/notes/:id') {
      const note = notes.find((n) => n.id === opts.params.id)!;
      note.archivedAt = '2026-12-03T11:00:00.000Z';
      return { note };
    }
    if (key === 'GET /api/settings/agent-memory/suggestions') return { suggestions };
    if (key === 'GET /api/settings/agent-memory/guides') return { guides: [{ key: 'overview', title: 'Overview', summary: 'Map of the admin', body: 'GUIDE BODY' }] };
    if (key === 'POST /api/settings/agent-memory/suggestions/:id') {
      const s = suggestions.find((x) => x.id === opts.params.id);
      suggestions = suggestions.filter((x) => x.id !== opts.params.id);
      if (input.decision === 'accept') notes.push({ ...baseNote, id: 'n2', title: s.op.title, scope: { type: 'store' } as any });
      return { suggestion: { ...s, status: 'accepted' } };
    }
    if (key === 'GET /api/settings/agent-memory/core') return { memory: { text: 'Reports in USD.', updatedAt: null, updatedBy: null }, limit: 3000 };
    if (key === 'PUT /api/settings/agent-memory/core') return { memory: { text: input.text, updatedAt: null, updatedBy: 'u1' }, limit: 3000 };
    if (key === 'GET /api/settings/agent-memory/revisions') return { revisions: [revision, { ...revision, id: 'r2', authorId: 'u2', authorName: 'Mia', reason: 'Accepted' }] };
    return { ok: true };
  });
});

describe('AgentMemoryPanel', () => {
  it('loads the store memory and counts its characters', async () => {
    render(<AgentMemoryPanel />);
    expect(((await screen.findByLabelText('Store memory')) as HTMLTextAreaElement).value).toBe('Reports in USD.');
    expect(screen.getByTestId('memory-counter').textContent).toBe('15 / 3000');
    fireEvent.change(screen.getByLabelText('Store memory'), { target: { value: 'Twelve chars' } });
    expect(screen.getByTestId('memory-counter').textContent).toBe('12 / 3000');
  });

  it('saves the text', async () => {
    render(<AgentMemoryPanel />);
    fireEvent.change(await screen.findByLabelText('Store memory'), { target: { value: 'Short answers.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('PUT /api/settings/agent-memory/core', { text: 'Short answers.' }));
  });

  it('lists the history with who and why, and restores a revision', async () => {
    render(<AgentMemoryPanel />);
    expect(await screen.findByText('User said reports are in USD')).toBeTruthy();
    expect(screen.getByText('Assistant')).toBeTruthy();
    expect(screen.getByText('Assistant, for Mia')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Restore' })[0]!);
    await waitFor(() => expect(apiCall).toHaveBeenCalledWith('POST /api/settings/agent-memory/revisions/:id/restore', null, { params: { id: 'r1' } }));
  });

  it('archiving a note from the table moves it to Archived', async () => {
    render(<AgentMemoryPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Notes' }));
    const row = await screen.findByRole('row', { name: /Rovina pages/ });
    expect(row.textContent).toContain('Funnel');
    fireEvent.click(screen.getByRole('button', { name: 'Archive Rovina pages' }));
    await waitFor(() => expect(screen.queryByRole('row', { name: /Rovina pages/ })).toBeNull());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Archived' }));
    expect(await screen.findByRole('row', { name: /Rovina pages/ })).toBeTruthy();
  });

  it('accepting a suggestion removes it and the note appears in Notes', async () => {
    render(<AgentMemoryPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Suggested (1)' }));
    expect(await screen.findByText('They said so')).toBeTruthy();
    expect(screen.getByText(/Member Two/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(screen.queryByText('They said so')).toBeNull());
    expect(apiCall).toHaveBeenCalledWith('POST /api/settings/agent-memory/suggestions/:id', { decision: 'accept' }, { params: { id: 's1' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(await screen.findByRole('row', { name: /Main funnel/ })).toBeTruthy();
  });

  it('shows the built-in guides read-only', async () => {
    render(<AgentMemoryPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Guides' }));
    expect(await screen.findByText('Map of the admin')).toBeTruthy();
    fireEvent.click(screen.getByText('Overview'));
    expect(screen.getByText('GUIDE BODY')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
