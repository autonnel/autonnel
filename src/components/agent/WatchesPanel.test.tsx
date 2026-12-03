// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import WatchesPanel from './WatchesPanel';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const row = (over: Record<string, unknown> = {}) => ({
  id: 'w1',
  name: 'Paid drop',
  sentence: 'Tell me when paid drops',
  state: 'error',
  pausedReason: null,
  consecutiveErrors: 3,
  cron: '0 9 * * *',
  timezone: 'UTC',
  nextRunAt: '2026-12-03T09:00:00.000Z',
  lastRunAt: '2026-12-02T09:00:00.000Z',
  channels: ["Owner's email", 'Slack (hooks.slack.com)'],
  ownerName: 'Ann',
  tier: 'A',
  reading: 'm.total.paid < 5',
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
const ALERT_RUN = { id: 'r1', startedAt: '2026-12-02T09:00:00.000Z', ms: 5, outcome: 'alert', values: { 'm.total.paid': 3 }, error: null, notified: [{ channel: 'Slack', status: 'failed', error: 'timeout' }] };

function mockFetch(watches: unknown[], runs: unknown[] = [ALERT_RUN]) {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/agent/watches') return json({ watches });
    if (url.includes('/runs')) {
      return json({ runs });
    }
    if (init?.method === 'PATCH' || init?.method === 'DELETE') return json({ ok: true });
    return json({}, 404);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

beforeEach(() => vi.restoreAllMocks());
afterEach(cleanup);

describe('WatchesPanel', () => {
  it('renders state, schedule in words, channels and owner', async () => {
    mockFetch([row(), row({ id: 'w2', name: 'Other', state: 'paused', pausedReason: 'Paused by Ann', cron: '1,2 3 * * *' })]);
    render(<WatchesPanel timezone="UTC" />);
    expect(await screen.findByText('Paid drop')).toBeTruthy();
    expect(screen.getByText('Daily at 09:00 UTC')).toBeTruthy();
    expect(screen.getByText('1,2 3 * * *')).toBeTruthy();
    expect(screen.getByText('Paused by Ann')).toBeTruthy();
    expect(screen.getAllByText('Slack (hooks.slack.com)').length).toBe(2);
    expect(screen.getByRole('button', { name: /Resume/ })).toBeTruthy();
  });

  it('expands the last runs with notification failures', async () => {
    mockFetch([row()]);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for Paid drop/ }));
    expect(await screen.findByText(/Slack: failed \(timeout\)/)).toBeTruthy();
    expect(screen.getByText('m.total.paid: 3')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/agent/watches/w1/runs?limit=20')).toBe(true);
  });

  it('a paused run row explains why it paused', async () => {
    const paused = (id: string, error: string | null) => ({ id, startedAt: '2026-12-02T09:00:00.000Z', ms: 1, outcome: 'paused', values: null, error, notified: null });
    mockFetch(
      [row({ state: 'paused', pausedReason: 'The owner no longer has the Agent: Watches permission.' })],
      [paused('r2', 'The owner can no longer use query_metric.'), paused('r1', null)],
    );
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for Paid drop/ }));
    const region = await screen.findByRole('region', { name: 'Runs of Paid drop' });
    await waitFor(() => expect(region.querySelectorAll('li')).toHaveLength(2));
    const [withError, withoutError] = [...region.querySelectorAll('li')];
    expect(withError.textContent).toContain('The owner can no longer use query_metric.');
    expect(withoutError.textContent).toContain('The owner no longer has the Agent: Watches permission.');
  });

  it('pause calls PATCH and reloads', async () => {
    mockFetch([row({ state: 'ok' })]);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Pause/ }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({ paused: true });
    });
  });

  it('delete asks for confirmation first', async () => {
    mockFetch([row()]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Delete/ }));
    expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'DELETE')).toBe(true));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('labels buttons with the watch name and links the runs region', async () => {
    mockFetch([row()]);
    render(<WatchesPanel timezone="UTC" />);
    const toggle = await screen.findByRole('button', { name: 'Show runs for Paid drop' });
    fireEvent.click(toggle);
    const region = await screen.findByRole('region', { name: 'Runs of Paid drop' });
    expect(toggle.getAttribute('aria-controls')).toBe(region.id);
    expect(screen.getByRole('button', { name: 'Pause Paid drop' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Paid drop' })).toBeTruthy();
  });

  it('refreshes expanded runs after pause and clears them after delete', async () => {
    mockFetch([row({ state: 'ok' })]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for/ }));
    await screen.findByText(/Slack: failed/);
    const runCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/runs')).length;
    expect(runCalls()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    await waitFor(() => expect(runCalls()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'DELETE')).toBe(true));
  });

  it('shows the empty state with a create-in-chat action', async () => {
    mockFetch([]);
    const listener = vi.fn();
    window.addEventListener('autonnel:agent-open', listener);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create a watch in chat' }));
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ prompt: 'Watch ' });
    window.removeEventListener('autonnel:agent-open', listener);
  });

  it('edit in chat opens the agent with the watch name', async () => {
    mockFetch([row()]);
    const listener = vi.fn();
    window.addEventListener('autonnel:agent-open', listener);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Edit .* in chat/ }));
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ prompt: 'Change the watch "Paid drop": ' });
    window.removeEventListener('autonnel:agent-open', listener);
  });

  it('shows the tier and reading, and AI verdicts in runs', async () => {
    const verdictRun = { id: 'r2', startedAt: '2026-12-02T09:00:00.000Z', ms: 5, outcome: 'alert', values: { verdict: true, reason: 'Paid fell to 1.' }, error: null, notified: null };
    mockFetch([row(), row({ id: 'w2', name: 'Paid AI', tier: 'B', reading: 'Asks: Is paid low?' })], [verdictRun]);
    render(<WatchesPanel timezone="UTC" />);
    expect(await screen.findByText('Asks: Is paid low?')).toBeTruthy();
    expect(screen.getByText('m.total.paid < 5')).toBeTruthy();
    expect(screen.getByText('AI question')).toBeTruthy();
    expect(screen.getByText('Rule')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show runs for Paid AI' }));
    const region = await screen.findByRole('region', { name: 'Runs of Paid AI' });
    await waitFor(() => expect(region.textContent).toContain('AI: alert. Paid fell to 1.'));
    expect(region.textContent).not.toContain('verdict:');
  });
});

describe('WatchesPanel event watches', () => {
  const eventRow = row({
    id: 'w9',
    name: 'Live page guard',
    state: 'alerting',
    consecutiveErrors: 0,
    cron: null,
    timezone: null,
    trigger: 'When: page deleted, page unpublished',
    alertingKeys: 2,
    reading: 'event.context.pages.0.visits3d > 0',
  });
  const eventRun = {
    id: 'r9',
    startedAt: '2026-12-02T09:00:00.000Z',
    ms: 4,
    outcome: 'alert',
    values: { entries: 3, skipped: 1, alerted: [{ key: 'page:p1', action: 'page.deleted', entityLabel: 'Spring sale' }, { key: 'page:p2', action: 'page.unpublished', entityLabel: null }] },
    error: null,
    notified: [{ channel: "Owner's email", status: 'sent' }],
  };

  it('shows the trigger, the alerting entity count and no clock time for the next run', async () => {
    mockFetch([eventRow]);
    render(<WatchesPanel timezone="UTC" />);
    expect(await screen.findByText('Live page guard')).toBeTruthy();
    expect(screen.getByText('On events: page deleted, page unpublished')).toBeTruthy();
    expect(screen.getByText('2 entities alerting')).toBeTruthy();
    expect(screen.getByText('On the next change')).toBeTruthy();
  });

  it('lists the entries of each run', async () => {
    mockFetch([eventRow], [eventRun]);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for Live page guard/ }));
    const region = await screen.findByRole('region', { name: 'Runs of Live page guard' });
    await waitFor(() => expect(region.textContent).toContain('Spring sale'));
    expect(region.textContent).toContain("3 changes checked, 1 outside the owner's funnels skipped");
    expect(region.textContent).toContain('page.deleted Spring sale');
    expect(region.textContent).toContain('page.unpublished page:p2');
    expect(region.textContent).not.toContain('[object Object]');
  });
});

describe('WatchesPanel collection watches', () => {
  const collectionRow = row({ id: 'w4', name: 'Live pages load', state: 'alerting', consecutiveErrors: 0, cron: '*/15 * * * *', alertingKeys: 3, collection: true, collectionItems: 120, reading: 'p.status != 200' });
  const collectionRun = {
    id: 'r7',
    startedAt: '2026-12-02T09:00:00.000Z',
    ms: 40,
    outcome: 'alert',
    values: { items: 120, checked: 50, alerting: 3, alerted: [{ key: 'item:p2', label: 'Page 2' }], recovered: 1, errors: 0, notReached: 0, rotation: { start: 0, runs: 1, complete: false } },
    error: null,
    notified: [{ channel: "Owner's email", status: 'sent' }],
  };

  it('shows how many items the watch checks and how many are alerting', async () => {
    mockFetch([collectionRow]);
    render(<WatchesPanel timezone="UTC" />);
    expect(await screen.findByText('Live pages load')).toBeTruthy();
    expect(screen.getByText('Checks 120 items')).toBeTruthy();
    expect(screen.getByText('3 items alerting')).toBeTruthy();
  });

  it('summarises each run by items checked, failing and recovered', async () => {
    mockFetch([collectionRow], [collectionRun]);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for Live pages load/ }));
    expect(await screen.findByText('50 of 120 items checked, 3 failing, 1 recovered')).toBeTruthy();
  });

  it('a plain scheduled watch whose rule reads items and checked is not shown as a collection', async () => {
    mockFetch([row({ id: 'w5', name: 'Counts' })], [{ ...collectionRun, values: { items: 4, checked: 2 } }]);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: /Show runs for Counts/ }));
    expect(await screen.findByText('items: 4, checked: 2')).toBeTruthy();
  });
});

describe('WatchesPanel goals', () => {
  const goal = (over: Record<string, unknown> = {}) => ({
    id: 'g1',
    text: 'Keep my landing pages healthy',
    ownerName: 'Ann',
    status: 'active',
    conversationId: 'c1',
    reviewState: 'ok',
    lastReviewAt: '2026-12-02T09:00:00.000Z',
    lastReviewNote: 'Checked the link watch; raised the threshold to 3 failures.',
    canDelete: true,
    ...over,
  });

  function mockGoals(watches: unknown[], goals: unknown[]) {
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/watches') return json({ watches, goals });
      if (init?.method === 'DELETE') return json({ deleted: 'g1' });
      return json({ runs: [] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  }

  const groupOf = (name: string) => screen.getByRole('rowgroup', { name });

  it('groups watches under their goal, then Other watches', async () => {
    mockGoals(
      [row({ id: 'w1', name: 'Link check', goalId: 'g1', managedBy: 'agent' }), row({ id: 'w2', name: 'Paid drop', goalId: null, managedBy: null })],
      [goal()],
    );
    render(<WatchesPanel timezone="UTC" />);
    await screen.findByText('Keep my landing pages healthy');
    const g = groupOf('Goal: Keep my landing pages healthy');
    expect(g.textContent).toContain('Link check');
    expect(g.textContent).toContain('Owner: Ann');
    expect(g.textContent).toContain('Managed by the assistant');
    expect(g.textContent).toContain('Last review 2 Dec 2026, 09:00');
    expect(g.textContent).toContain('Checked the link watch; raised the threshold to 3 failures.');
    expect(g.textContent).not.toContain('Paid drop');
    const other = groupOf('Other watches');
    expect(other.textContent).toContain('Paid drop');
    expect(other.textContent).not.toContain('Link check');
  });

  it("lists the goal's notes and the watch's notes, with the body on demand", async () => {
    mockGoals([row({ id: 'w1', name: 'Link check', goalId: 'g1', managedBy: 'agent' })], [goal()]);
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/settings/agent-memory/notes') && url.includes('goal%3Ag1')) {
        return json({ notes: [{ id: 'n1', title: 'Why this goal', summary: 'Launch week', body: 'GOAL NOTE BODY', scope: { type: 'goal', id: 'g1' } }], nextCursor: null });
      }
      if (url.includes('/api/settings/agent-memory/notes') && url.includes('watch%3Aw1')) {
        return json({ notes: [{ id: 'n2', title: 'Known flake', summary: 'CDN blips at 3am', body: 'WATCH NOTE BODY', scope: { type: 'watch', id: 'w1' } }], nextCursor: null });
      }
      return base(input, init);
    });
    render(<WatchesPanel timezone="UTC" />);
    const g = await screen.findByRole('region', { name: 'Notes for Keep my landing pages healthy' });
    expect(g.textContent).toContain('Why this goal');
    expect(g.textContent).toContain('Launch week');
    fireEvent.click(screen.getByText('Why this goal'));
    expect(g.textContent).toContain('GOAL NOTE BODY');
    fireEvent.click(screen.getByRole('button', { name: 'Show runs for Link check' }));
    expect((await screen.findByRole('region', { name: 'Notes for Link check' })).textContent).toContain('Known flake');
  });

  it('shows why reviews are not running', async () => {
    mockGoals([], [goal({ reviewState: 'no_model', lastReviewAt: null, lastReviewNote: null }), goal({ id: 'g2', text: 'Second', reviewState: 'budget' })]);
    render(<WatchesPanel timezone="UTC" />);
    expect(await screen.findByText('No model: reviews are off')).toBeTruthy();
    expect(screen.getByText('AI allowance used up')).toBeTruthy();
    expect(groupOf('Goal: Second').textContent).toContain('Checked the link watch');
  });

  it('opens the goal conversation', async () => {
    mockGoals([], [goal()]);
    const opened: unknown[] = [];
    window.addEventListener('autonnel:agent-open', (e) => opened.push((e as CustomEvent).detail));
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation' }));
    expect(opened).toEqual([{ conversationId: 'c1' }]);
  });

  it('deletes a goal after confirming, and reloads', async () => {
    mockGoals([row({ goalId: 'g1', managedBy: 'agent' })], [goal()]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<WatchesPanel timezone="UTC" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete goal Keep my landing pages healthy' }));
    expect(confirm.mock.calls[0][0]).toBe('Delete the goal "Keep my landing pages healthy" and its 1 watch?');
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => String(u) === '/api/agent/goals/g1' && (i as RequestInit)?.method === 'DELETE')).toBe(true));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => String(u) === '/api/agent/watches')).toHaveLength(2));
  });

  it('hides Delete goal when the viewer may not delete it, and keeps person-created rows unchanged', async () => {
    mockGoals([row({ id: 'w2', goalId: null, managedBy: null })], [goal({ canDelete: false })]);
    render(<WatchesPanel timezone="UTC" />);
    await screen.findByText('Keep my landing pages healthy');
    expect(screen.queryByRole('button', { name: /Delete goal/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Paid drop' })).toBeTruthy();
    expect(groupOf('Goal: Keep my landing pages healthy').textContent).toContain('No watches');
  });

  it('without goals keeps the single list', async () => {
    mockGoals([row()], []);
    render(<WatchesPanel timezone="UTC" />);
    await screen.findByText('Paid drop');
    expect(screen.queryByText('Other watches')).toBeNull();
  });
});
