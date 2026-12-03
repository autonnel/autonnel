// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import AgentSettingsPanel from './AgentSettingsPanel';
import type { AgentSettingsWire } from '@/contracts/settings';

const initial: AgentSettingsWire = {
  model: null,
  effective: { name: 'claude', source: 'platform', protocol: 'anthropic', toolCalling: true },
  textModels: [
    { name: 'claude', provider: 'anthropic', toolCheck: 'passed' },
    { name: 'cf', provider: 'workers-ai', toolCheck: 'failed' },
  ],
  usage: {
    today: { turns: 3, tokensIn: 1200, tokensOut: 300 },
    month: { turns: 40, tokensIn: 50000, tokensOut: 9000 },
  },
  allowance: null,
  renderBackend: null,
};

beforeEach(() => h.apiCall.mockReset());

describe('AgentSettingsPanel', () => {
  it('shows the effective model and source', () => {
    render(<AgentSettingsPanel initial={initial} />);
    expect(screen.getByText(/claude/, { selector: '[data-testid="effective"]' }).textContent).toMatch(/platform/);
    expect(screen.getByText(/40/, { selector: '[data-testid="usage-month"]' })).toBeTruthy();
  });

  it('shows the daily allowance when there is one', () => {
    const { unmount } = render(<AgentSettingsPanel initial={initial} />);
    expect(screen.queryByTestId('usage-allowance')).toBeNull();
    unmount();
    render(<AgentSettingsPanel initial={{ ...initial, allowance: { dailyTokens: 200000, usedToday: 1500 } }} />);
    expect(screen.getByTestId('usage-allowance').textContent).toBe('Daily allowance: 1,500 of 200,000 tokens used');
  });

  it('marks models that failed the tool check and warns when the current one has not passed', () => {
    const { unmount } = render(<AgentSettingsPanel initial={initial} />);
    expect(screen.getByRole('option', { name: 'cf (failed the tool check)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'claude' })).toBeTruthy();
    expect(screen.getByTestId('effective').textContent).not.toMatch(/has not passed/);
    unmount();
    render(<AgentSettingsPanel initial={{ ...initial, effective: { name: 'cf', source: 'default', protocol: 'workers-ai', toolCalling: false } }} />);
    expect(screen.getByTestId('effective').textContent).toMatch(/has not passed the tool check/);
    expect(screen.getByRole('option', { name: 'Default text model' })).toBeTruthy();
  });

  it('shows the active render_page backend and links to Integrations', () => {
    const cases = [
      ['binding', 'Workers binding'],
      ['api', 'API key'],
      [null, 'Not available'],
    ] as const;
    for (const [renderBackend, label] of cases) {
      const { unmount } = render(<AgentSettingsPanel initial={{ ...initial, renderBackend }} />);
      expect(screen.getByTestId('render-backend').textContent).toContain(label);
      expect(screen.getByRole('link', { name: /Settings, Integrations/ }).getAttribute('href')).toBe('/settings/integrations');
      unmount();
    }
  });

  it('rotates the probe key after confirmation', async () => {
    h.apiCall.mockResolvedValue({ rotatedAt: '2026-12-02T10:00:00.000Z' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<AgentSettingsPanel initial={initial} />);
    const button = screen.getByRole('button', { name: 'Rotate probe key' });
    fireEvent.click(button);
    expect(h.apiCall).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(h.apiCall).toHaveBeenCalledWith('POST /api/settings/agent/probe-secret', null));
    expect(await screen.findByText('Probe key rotated')).toBeTruthy();
    confirm.mockRestore();
  });
});
