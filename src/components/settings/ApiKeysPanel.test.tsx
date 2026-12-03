import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import ApiKeysPanel, { buildAgentPrompt } from './ApiKeysPanel';

const origin = window.location.origin;

describe('buildAgentPrompt', () => {
  it('keeps the REST prompt unchanged when MCP is off', () => {
    const prompt = buildAgentPrompt('https://shop.example.com', 'ak_123', { mcpEnabled: false });
    expect(prompt).toBe(
      [
        'API key: ak_123',
        'Skill: https://shop.example.com/SKILL.md',
        'Read the skill first, then call the API of https://shop.example.com with the header "Authorization: Bearer <API key>" to build and edit pages and funnels. Save changes as drafts and wait for my OK before publishing.',
        '',
        'Task: ',
      ].join('\n'),
    );
  });

  it('tells the agent how to connect to MCP when MCP is on', () => {
    const prompt = buildAgentPrompt('https://shop.example.com', 'ak_123', { mcpEnabled: true });
    expect(prompt.startsWith('API key: ak_123\n')).toBe(true);
    expect(prompt).toContain('Skill: https://shop.example.com/SKILL.md');
    expect(prompt).toContain('MCP server at https://shop.example.com/api/mcp');
    expect(prompt).toContain('"Authorization: Bearer <API key>"');
    expect(prompt).toContain('use only its tools');
    expect(prompt).toContain('wait for my OK before publishing');
    expect(prompt.endsWith('Task: ')).toBe(true);
  });
});

describe('ApiKeysPanel agent prompt', () => {
  const writeText = vi.fn();

  beforeEach(() => {
    h.apiCall.mockReset();
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  it('shows a placeholder key before a key is created and copies the prompt', () => {
    render(<ApiKeysPanel initialKeys={[]} origin="http://internal" />);
    const box = screen.getByLabelText('Agent prompt') as HTMLTextAreaElement;
    expect(box.value).toContain(`call the API of ${origin}`);
    expect(box.value).toContain('API key: YOUR_API_KEY');
    expect(box.value).toContain(`Skill: ${origin}/SKILL.md`);
    expect(screen.getByText(/replace YOUR_API_KEY/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0]);
    expect(writeText).toHaveBeenCalledWith(box.value);
  });

  it('fills in the newly created key', async () => {
    h.apiCall.mockImplementation(async (route: string) => {
      if (route === 'POST /api/api-keys') return { key: 'ak_fresh_secret' };
      return { apiKeys: [] };
    });
    render(<ApiKeysPanel initialKeys={[]} origin={origin} />);
    fireEvent.click(screen.getByRole('button', { name: '+ New key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect((screen.getByLabelText('Agent prompt') as HTMLTextAreaElement).value).toContain(
        'API key: ak_fresh_secret',
      ),
    );
    expect(screen.getByText(/treat it as a secret/)).toBeTruthy();
  });
});

describe('ApiKeysPanel ownership', () => {
  const base = { writeAccess: false, isActive: true, expiresAt: null, createdAt: '2026-01-01T00:00:00.000Z' };
  const keys = [
    { ...base, id: 'k1', name: 'mine', key: 'ak_1…aaaa', owner: 'Ana', mine: true },
    { ...base, id: 'k2', name: 'theirs', key: 'ak_2…bbbb', owner: 'Bo', mine: false },
    { ...base, id: 'k3', name: 'orphan', key: 'ak_3…cccc', owner: null, mine: false },
  ];

  it('shows owners to a key manager and lets only the owner toggle write access', () => {
    render(<ApiKeysPanel initialKeys={keys} origin={origin} showOwners />);
    expect(screen.getByText('Ana (you)')).toBeTruthy();
    expect(screen.getByText('Bo')).toBeTruthy();
    expect(screen.getByText('No owner')).toBeTruthy();
    expect((screen.getByLabelText('Write access for mine') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Write access for theirs') as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides the owner column from a regular member', () => {
    render(<ApiKeysPanel initialKeys={[keys[0]]} origin={origin} />);
    expect(screen.queryByText('Owner')).toBeNull();
    expect(screen.queryByText('Ana (you)')).toBeNull();
  });
});
