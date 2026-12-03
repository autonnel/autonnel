// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import AlertView from './AlertView';
import type { AlertSummary } from '@/lib/agent/watches/alert-conversation';

afterEach(cleanup);

const summary = (over: Partial<AlertSummary> = {}): AlertSummary => ({
  deleted: false,
  watchName: 'Paid drop',
  outcome: 'alert',
  startedAt: '2026-12-02T09:00:00.000Z',
  tier: 'A',
  reading: 'm.total.paid < 5',
  values: { 'm.total.paid': 3 },
  verdict: null,
  reason: null,
  trigger: null,
  events: null,
  ...over,
});

describe('AlertView', () => {
  it('shows a tier A rule and its values', () => {
    render(<AlertView conversationId="c1" summary={summary()} timezone="UTC" />);
    expect(screen.getByText('m.total.paid < 5')).toBeTruthy();
    expect(screen.getByText(/"m.total.paid": 3/)).toBeTruthy();
  });

  it('shows the AI reading and verdict reason for a B run', () => {
    render(
      <AlertView
        conversationId="c1"
        summary={summary({ tier: 'B', reading: 'Asks: Is paid low?', values: { verdict: true, reason: 'Paid fell to 1.' }, verdict: true, reason: 'Paid fell to 1.' })}
        timezone="UTC"
      />,
    );
    expect(screen.getByText('Asks: Is paid low?')).toBeTruthy();
    expect(screen.getByText('AI verdict: alert')).toBeTruthy();
    expect(screen.getByText('Paid fell to 1.')).toBeTruthy();
    expect(screen.queryByText(/"verdict"/)).toBeNull();
  });

  it('lists the changes of an event run instead of raw values', () => {
    render(
      <AlertView
        conversationId="c1"
        summary={summary({
          watchName: 'Live page guard',
          trigger: 'When: page deleted',
          reading: 'event.context.pages.0.visits3d > 0',
          values: { entries: 2, skipped: 0, alerted: [{ key: 'page:p1', action: 'page.deleted', entityLabel: 'Spring sale' }] },
          events: { checked: 2, skipped: 0, alerted: [{ key: 'page:p1', action: 'page.deleted', entityLabel: 'Spring sale' }] },
        })}
        timezone="UTC"
      />,
    );
    expect(screen.getByText('When: page deleted')).toBeTruthy();
    expect(screen.getByText('2 changes checked')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Changes that alerted' });
    expect(list.textContent).toBe('page.deleted Spring sale');
    expect(screen.queryByText(/"alerted"/)).toBeNull();
  });
});
