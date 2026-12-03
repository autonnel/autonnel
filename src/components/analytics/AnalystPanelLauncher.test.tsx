// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AnalystPanelLauncher from './AnalystPanelLauncher';
import { AGENT_OPEN_EVENT } from '@/components/agent/open-agent';

afterEach(() => {
  cleanup();
  delete document.body.dataset.agent;
});

describe('AnalystPanelLauncher', () => {
  it('opens the assistant with the funnel context', () => {
    document.body.dataset.agent = 'on';
    const listener = vi.fn();
    window.addEventListener(AGENT_OPEN_EVENT, listener);
    render(<AnalystPanelLauncher funnelId="f1" funnelName="Summer" />);
    fireEvent.click(screen.getByRole('button', { name: /Ask AI analyst/ }));
    window.removeEventListener(AGENT_OPEN_EVENT, listener);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
      context: { kind: 'funnel', id: 'f1', label: 'Summer', path: window.location.pathname },
    });
  });

  it('renders nothing when the assistant is unavailable', () => {
    render(<AnalystPanelLauncher />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
