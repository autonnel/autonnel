// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentPageContext } from '@/lib/agent/types';
import AgentPanel from './AgentPanel';
import { openAgent } from './open-agent';

const FUNNEL: AgentPageContext = { kind: 'funnel', id: 'f1', label: 'Summer Sale', path: '/funnel/f1' };

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

function ndjson(events: unknown[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
function mockFetch(route: Route) {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init));
  global.fetch = fetchMock as unknown as typeof fetch;
}

function chatBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url) === '/api/agent/chat' && (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

const answer = (text: string, extra: unknown[] = []) => [
  { type: 'conversation', id: 'conv-1' },
  { type: 'start' },
  ...extra,
  { type: 'text-delta', delta: text },
  { type: 'done', explanation: text, truncated: false, timedOut: false },
];

async function ask(question: string) {
  fireEvent.change(screen.getByPlaceholderText(/ask about/i), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}

function renderOpen(props: Partial<React.ComponentProps<typeof AgentPanel>> = {}) {
  sessionStorage.setItem('autonnel:agent:open', '1');
  return render(<AgentPanel context={FUNNEL} canUse canConfigure={false} {...props} />);
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AgentPanel', () => {
  it('sends the page context with the first message', async () => {
    mockFetch(() => ndjson(answer('Done.')));
    renderOpen();
    await ask('How is it doing?');
    await screen.findByText('Done.');
    expect(chatBodies()).toEqual([{ message: 'How is it doing?', context: FUNNEL }]);
  });

  it('renders streamed text and a tool step', async () => {
    mockFetch(() => ndjson(answer('Conversion is 3.1%.', [
      { type: 'tool-call', toolName: 'funnel_report', input: { funnelId: 'f1' } },
      { type: 'tool-result', toolName: 'funnel_report', summary: '4 steps, 120 visitors', ms: 42 },
    ])));
    renderOpen();
    await ask('Conversion?');
    await screen.findByText('Conversion is 3.1%.');
    expect(screen.getByText(/funnel report/i)).toBeTruthy();
    expect(screen.getByText('4 steps, 120 visitors')).toBeTruthy();
  });

  it('stores the conversation id in sessionStorage and reloads it', async () => {
    mockFetch((url) => {
      if (url === '/api/agent/conversations/conv-1') {
        return json({
          id: 'conv-1',
          title: 'First question',
          context: FUNNEL,
          messages: [
            { id: 'm1', role: 'user', content: 'First question', trace: null, createdAt: '2026-12-01T00:00:00Z' },
            { id: 'm2', role: 'assistant', content: 'Stored answer', trace: [{ toolName: 'funnel_report', ok: true, summary: '4 steps', ms: 10 }], createdAt: '2026-12-01T00:00:01Z' },
          ],
        });
      }
      return ndjson(answer('Fresh answer'));
    });
    const first = renderOpen();
    await ask('First question');
    await screen.findByText('Fresh answer');
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('conv-1');
    first.unmount();

    render(<AgentPanel context={FUNNEL} canUse canConfigure={false} />);
    await screen.findByText('Stored answer');
    expect(screen.getByText('4 steps')).toBeTruthy();
    expect(screen.getByText('First question', { selector: 'div' })).toBeTruthy();

    await ask('Follow up');
    await waitFor(() => expect(chatBodies()).toHaveLength(2));
    expect(chatBodies()[1]).toMatchObject({ conversationId: 'conv-1', message: 'Follow up' });
  });

  it('removing the context chip sends kind none', async () => {
    mockFetch(() => ndjson(answer('General answer')));
    renderOpen();
    expect(screen.getByText(/Looking at:/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove page context' }));
    expect(screen.queryByText(/Looking at:/)).toBeNull();
    await ask('Anything?');
    await screen.findByText('General answer');
    expect(chatBodies()[0].context).toEqual({ kind: 'none', path: '/funnel/f1' });
  });

  it('shows the settings link on 412 only when canConfigure', async () => {
    mockFetch(() => json({ error: 'No model', code: 'LLM_NOT_CONFIGURED' }, 412));
    const view = renderOpen({ canConfigure: true });
    await ask('Hi');
    const link = await screen.findByRole('link', { name: /Settings/ });
    expect(link.getAttribute('href')).toBe('/settings/agent');
    view.unmount();

    renderOpen({ canConfigure: false });
    await ask('Hi');
    await screen.findByText(/ask an administrator/i);
    expect(screen.queryByRole('link', { name: /Settings/ })).toBeNull();
  });

  it('shows the rate limit message on 429', async () => {
    mockFetch(() => json({ error: 'Too many' }, 429));
    renderOpen();
    await ask('Hi');
    await screen.findByText('Too many questions, try again in a minute');
  });

  it("a stale funnel context still sends and renders the tool's not-found answer", async () => {
    const stale: AgentPageContext = { kind: 'funnel', id: 'deleted', label: 'Old funnel', path: '/funnel/deleted' };
    mockFetch(() => ndjson(answer('I could not find that funnel.', [
      { type: 'tool-call', toolName: 'funnel_report', input: { funnelId: 'deleted' } },
      { type: 'tool-result', toolName: 'funnel_report', summary: 'Funnel not found' },
    ])));
    renderOpen({ context: stale });
    await ask('How is it?');
    await screen.findByText('I could not find that funnel.');
    expect(screen.getByText('Funnel not found')).toBeTruthy();
    expect(chatBodies()[0].context).toEqual(stale);
  });

  it('openAgent opens the panel with the given context', async () => {
    mockFetch(() => ndjson(answer('ok')));
    render(<AgentPanel context={{ kind: 'none', path: '/analytics' }} canUse canConfigure={false} />);
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    act(() => {
      openAgent({ context: { kind: 'funnel', id: 'f2', label: 'Winter', path: '/analytics' }, prompt: 'Why?' });
    });
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeTruthy();
    expect(screen.getByText('Winter')).toBeTruthy();
    expect((screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement).value).toBe('Why?');
    expect(sessionStorage.getItem('autonnel:agent:open')).toBe('1');
  });

  it('does not take focus when the panel is restored open, only when the user opens it', () => {
    mockFetch(() => ndjson(answer('ok')));
    const first = renderOpen();
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeTruthy();
    expect(document.activeElement).not.toBe(screen.getByPlaceholderText(/ask about/i));
    first.unmount();

    sessionStorage.clear();
    render(<AgentPanel context={FUNNEL} canUse canConfigure={false} />);
    act(() => {
      openAgent();
    });
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/ask about/i));
  });

  it('toggles with Cmd+J but not while typing in another input', () => {
    mockFetch(() => ndjson(answer('ok')));
    render(
      <>
        <input aria-label="Other field" />
        <AgentPanel context={FUNNEL} canUse canConfigure={false} />
      </>,
    );
    fireEvent.keyDown(screen.getByLabelText('Other field'), { key: 'j', metaKey: true });
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    fireEvent.keyDown(document.body, { key: 'j', ctrlKey: true });
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeTruthy();
    fireEvent.keyDown(screen.getByPlaceholderText(/ask about/i), { key: 'j', metaKey: true });
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
  });

  describe('confirmation cards', () => {
    const view = (over: Record<string, unknown> = {}) => ({
      id: 'act-1',
      tool: 'update_funnel',
      title: 'Update funnel Summer Sale',
      args: { funnelId: 'f1', name: 'Winter Sale' },
      preview: { changes: [{ field: 'name', before: 'Summer Sale', after: 'Winter Sale' }] },
      destructive: false,
      status: 'pending',
      error: null,
      expiresAt: '2026-12-02T01:00:00.000Z',
      ...over,
    });
    const proposal = (action = view()) => [
      { type: 'conversation', id: 'conv-1' },
      { type: 'start' },
      { type: 'tool-call', toolName: action.tool, input: action.args },
      { type: 'confirm', action },
      { type: 'text-delta', delta: 'Please confirm the rename.' },
      { type: 'done', explanation: 'Please confirm the rename.', truncated: false, timedOut: false },
    ];
    const settled = async (name: string) => {
      await screen.findByRole('button', { name });
      await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false));
      return screen.getByRole('button', { name });
    };
    const runCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === '/api/agent/actions/act-1/run');

    it('renders the card with diff rows and Run / Cancel', async () => {
      mockFetch(() => ndjson(proposal()));
      renderOpen();
      await ask('Rename it');
      await screen.findByText('Please confirm the rename.');
      const card = screen.getByRole('group', { name: 'Update funnel Summer Sale' });
      expect(card.textContent).toContain('Summer Sale');
      expect(card.textContent).toContain('Winter Sale');
      expect(screen.getByRole('cell', { name: 'name' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    });

    it('Run calls the endpoint once on double click and streams the reply', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      mockFetch(async (url) => {
        if (url === '/api/agent/actions/act-1/run') {
          await gate;
          return ndjson([
            { type: 'action-result', action: view({ status: 'done' }) },
            { type: 'start' },
            { type: 'text-delta', delta: 'Renamed to Winter Sale.' },
            { type: 'done', explanation: 'Renamed to Winter Sale.', truncated: false, timedOut: false },
          ]);
        }
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      const run = await settled('Run');
      fireEvent.click(run);
      fireEvent.click(run);
      expect((run as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement).disabled).toBe(true);
      release();
      await screen.findByText('Renamed to Winter Sale.');
      expect(runCalls()).toHaveLength(1);
      expect(screen.getByText('Done')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
      expect((screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement).disabled).toBe(false);
    });

    it('a run rejected as expired shows the server error and Expired', async () => {
      mockFetch((url) => {
        if (url === '/api/agent/actions/act-1/run') return json({ error: 'This change expired. Ask again.' }, 410);
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      fireEvent.click(await settled('Run'));
      await screen.findByText(/This change expired. Ask again./);
      expect(screen.getByText(/Expired/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    });

    it('a run rejected as already decided reloads the action status', async () => {
      mockFetch((url) => {
        if (url === '/api/agent/actions/act-1/run') return json({ error: 'This change was already handled.' }, 409);
        if (url === '/api/agent/conversations/conv-1') {
          return json({ id: 'conv-1', title: 'Rename it', context: FUNNEL, messages: [], actions: [view({ status: 'cancelled' })] });
        }
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      fireEvent.click(await settled('Run'));
      await screen.findByText('Cancelled');
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    });

    it('Cancel shows Cancelled', async () => {
      mockFetch((url) => {
        if (url === '/api/agent/actions/act-1/cancel') return json({ action: view({ status: 'cancelled' }) });
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      fireEvent.click(await settled('Cancel'));
      await screen.findByText('Cancelled');
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
      expect(runCalls()).toHaveLength(0);
    });

    it('a loaded conversation restores a done card without buttons at its trace position', async () => {
      sessionStorage.setItem('autonnel:agent:conversation', 'conv-1');
      mockFetch(() => json({
        id: 'conv-1',
        title: 'Rename it',
        context: FUNNEL,
        messages: [
          { id: 'm1', role: 'user', content: 'Rename it', trace: null, createdAt: '2026-12-01T00:00:00Z' },
          {
            id: 'm2',
            role: 'assistant',
            content: 'Please confirm the rename.',
            trace: [
              { toolName: 'funnel_report', ok: true, summary: '4 steps', ms: 10 },
              { toolName: 'update_funnel', ok: true, summary: 'awaiting confirmation', ms: 5, actionId: 'act-1' },
            ],
            createdAt: '2026-12-01T00:00:01Z',
          },
          { id: 'm3', role: 'assistant', content: 'Renamed.', trace: null, createdAt: '2026-12-01T00:00:02Z' },
        ],
        actions: [view({ status: 'done' })],
      }));
      renderOpen();
      const card = await screen.findByRole('group', { name: 'Update funnel Summer Sale' });
      expect(screen.getByText('Done')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
      expect(screen.queryByText('awaiting confirmation')).toBeNull();
      const report = screen.getByText('4 steps');
      const answerText = screen.getByText('Please confirm the rename.');
      expect(report.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(card.compareDocumentPosition(answerText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a failed action shows its error', async () => {
      sessionStorage.setItem('autonnel:agent:conversation', 'conv-1');
      mockFetch(() => json({
        id: 'conv-1',
        title: 'Rename it',
        context: FUNNEL,
        messages: [
          { id: 'm2', role: 'assistant', content: '', trace: [{ toolName: 'update_funnel', ok: true, summary: 'awaiting confirmation', ms: 5, actionId: 'act-1' }], createdAt: '2026-12-01T00:00:01Z' },
        ],
        actions: [view({ status: 'failed', error: 'Funnel not found' })],
      }));
      renderOpen();
      await screen.findByText('Failed: Funnel not found');
    });

    it('labels a change filed as a suggestion as waiting for approval', async () => {
      const filed = view({ id: 'act-3', tool: 'update_core_memory', title: 'Update memory', args: {}, preview: null, status: 'done', autoApplied: true, suggested: true });
      mockFetch(() => ndjson([
        { type: 'conversation', id: 'conv-1' },
        { type: 'start' },
        { type: 'applied', action: filed },
        { type: 'done', explanation: 'Filed it.', truncated: false, timedOut: false },
      ]));
      renderOpen();
      await ask('Remember X');
      await screen.findByText('Filed it.');
      const card = screen.getByRole('group', { name: 'Update memory' });
      expect(card.textContent).toContain('Suggested: waiting for someone with Settings: Agent to accept it');
      expect(card.textContent).not.toContain('Applied by the assistant');
    });

    it('renders a change applied by the assistant as a closed card from the stream', async () => {
      const applied = view({ id: 'act-2', tool: 'pause_watch', title: 'Pause watch', args: { id: 'w1', paused: true }, preview: { changes: [{ field: 'State', before: 'ok', after: 'paused' }] }, status: 'done', autoApplied: true });
      mockFetch(() => ndjson([
        { type: 'conversation', id: 'conv-1' },
        { type: 'start' },
        { type: 'tool-call', toolName: 'pause_watch', input: applied.args },
        { type: 'applied', action: applied },
        { type: 'text-delta', delta: 'I paused the watch.' },
        { type: 'done', explanation: 'I paused the watch.', truncated: false, timedOut: false },
      ]));
      renderOpen();
      await ask('Pause it');
      await screen.findByText('I paused the watch.');
      const card = screen.getByRole('group', { name: 'Pause watch' });
      expect(card.textContent).toContain('Applied by the assistant');
      expect(card.textContent).toContain('paused');
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(screen.queryByText('Done')).toBeNull();
      expect(document.querySelector('.autonnel-puck-ai-panel__tool-entry')).toBeNull();
    });

    it('restores an applied card from history, and shows a failed one as not applied', async () => {
      sessionStorage.setItem('autonnel:agent:conversation', 'conv-1');
      mockFetch(() => json({
        id: 'conv-1',
        title: 'Tune',
        context: FUNNEL,
        messages: [
          { id: 'm1', role: 'user', content: 'Tune my goal', trace: null, createdAt: '2026-12-01T00:00:00Z' },
          {
            id: 'm2',
            role: 'assistant',
            content: 'Changed two watches.',
            trace: [
              { toolName: 'update_watch', ok: true, summary: 'applied', ms: 5, actionId: 'act-1' },
              { toolName: 'pause_watch', ok: false, summary: 'Watch not found.', ms: 5, actionId: 'act-2' },
            ],
            createdAt: '2026-12-01T00:00:01Z',
          },
        ],
        actions: [
          view({ tool: 'update_watch', title: 'Update watch', status: 'done', autoApplied: true }),
          view({ id: 'act-2', tool: 'pause_watch', title: 'Pause watch', status: 'failed', error: 'Watch not found.', autoApplied: true }),
        ],
      }));
      renderOpen();
      const card = await screen.findByRole('group', { name: 'Update watch' });
      expect(card.textContent).toContain('Applied by the assistant');
      const failed = screen.getByRole('group', { name: 'Pause watch' });
      expect(failed.textContent).toContain('Not applied: Watch not found.');
      expect(failed.textContent).not.toContain('Applied by the assistant');
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    });

    it('a destructive card labels its button Run (deletes)', async () => {
      mockFetch(() => ndjson(proposal(view({ tool: 'delete_page', title: 'Delete page Old', destructive: true, preview: null, args: { pageId: 'p1' } }))));
      renderOpen();
      await ask('Delete it');
      const button = await screen.findByRole('button', { name: 'Run (deletes)' });
      expect(button.className).toContain('bg-red-600');
    });

    it('masks secret values in the args and shows args expanded without a preview', async () => {
      mockFetch(() => ndjson(proposal(view({
        tool: 'set_domain_email_provider',
        title: 'Set email provider for shop.com',
        preview: null,
        args: { domain: 'shop.com', provider: { apiKey: 'sk-live-123', nested: [{ password: 'hunter2' }] }, region: 'us-east-1' },
      }))));
      renderOpen();
      await ask('Use SES');
      const card = await screen.findByRole('group', { name: 'Set email provider for shop.com' });
      const details = card.querySelector('details')!;
      expect(details.open).toBe(true);
      expect(card.textContent).toContain('shop.com');
      expect(card.textContent).toContain('us-east-1');
      expect(card.textContent).not.toContain('sk-live-123');
      expect(card.textContent).not.toContain('hunter2');
      expect(card.textContent).toContain('••••');
    });

    it('masks secret-like key names but shows other keys ending in Key', async () => {
      mockFetch(() => ndjson(proposal(view({
        preview: null,
        args: { templateKey: 'custom:abc', apiKey: 'k-111', secretAccessKey: 's-222', webhookSecret: 'w-333' },
      }))));
      renderOpen();
      await ask('Do it');
      const card = await screen.findByRole('group', { name: 'Update funnel Summer Sale' });
      expect(card.textContent).toContain('custom:abc');
      for (const hidden of ['k-111', 's-222', 'w-333']) expect(card.textContent).not.toContain(hidden);
    });

    it('shows a pending action that no message references, with its buttons', async () => {
      sessionStorage.setItem('autonnel:agent:conversation', 'conv-1');
      mockFetch(() => json({
        id: 'conv-1',
        title: 'Rename it',
        context: FUNNEL,
        messages: [{ id: 'm1', role: 'user', content: 'Rename it', trace: null, createdAt: '2026-12-01T00:00:00Z' }],
        actions: [view()],
      }));
      renderOpen();
      await screen.findByRole('group', { name: 'Update funnel Summer Sale' });
      expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    });

    it('does not offer Regenerate on a message holding a pending card', async () => {
      mockFetch((url) => {
        if (url === '/api/agent/actions/act-1/cancel') return json({ action: view({ status: 'cancelled' }) });
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      await settled('Run');
      expect(screen.queryByRole('button', { name: 'Regenerate' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await screen.findByText('Cancelled');
      expect(screen.getByRole('button', { name: 'Regenerate' })).toBeTruthy();
    });

    it('a run stream that breaks after the result shows a network error', async () => {
      mockFetch((url) => {
        if (url === '/api/agent/actions/act-1/run') {
          const encoder = new TextEncoder();
          let pulls = 0;
          return new Response(new ReadableStream({
            pull(controller) {
              pulls += 1;
              if (pulls === 1) controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'action-result', action: view({ status: 'done' }) })}\n`));
              else controller.error(new Error('connection reset'));
            },
          }), { status: 200 });
        }
        return ndjson(proposal());
      });
      renderOpen();
      await ask('Rename it');
      fireEvent.click(await settled('Run'));
      await screen.findByText('Network error: connection reset.');
      expect(screen.getByText('Done')).toBeTruthy();
    });

    it('keeps args collapsed when there is a preview', async () => {
      mockFetch(() => ndjson(proposal()));
      renderOpen();
      await ask('Rename it');
      const card = await screen.findByRole('group', { name: 'Update funnel Summer Sale' });
      expect(card.querySelector('details')!.open).toBe(false);
    });
  });

  it('a truncated turn shows Continue, which sends Continue', async () => {
    let calls = 0;
    mockFetch(() => {
      calls += 1;
      return calls === 1
        ? ndjson([
          { type: 'conversation', id: 'conv-1' },
          { type: 'start' },
          { type: 'text-delta', delta: 'Partial answer' },
          { type: 'done', explanation: 'Partial answer', truncated: true, timedOut: false },
        ])
        : ndjson(answer('Rest of the answer'));
    });
    renderOpen();
    await ask('Long question');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await screen.findByText('Rest of the answer');
    expect(chatBodies()[1]).toMatchObject({ conversationId: 'conv-1', message: 'Continue' });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('renders nothing without the agent feature', () => {
    sessionStorage.setItem('autonnel:agent:open', '1');
    render(<AgentPanel context={FUNNEL} canUse={false} canConfigure={false} />);
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
  });
});

describe('AgentPanel alert conversations', () => {
  it('openAgent with conversationId loads it', async () => {
    mockFetch((url) =>
      url === '/api/agent/conversations/alert-1'
        ? json({ id: 'alert-1', title: 'Alert: Paid drop', messages: [{ role: 'assistant', content: 'Hello from alert', trace: null }], actions: [] })
        : json({}, 404),
    );
    renderOpen();
    act(() => openAgent({ conversationId: 'alert-1', prompt: 'Why did this alert fire?' }));
    await screen.findByText('Hello from alert');
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('alert-1');
    expect((screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement).value).toBe('Why did this alert fire?');
  });

  it('an empty alert conversation suggests a question about the alert', async () => {
    mockFetch((url) =>
      url === '/api/agent/conversations/alert-9'
        ? json({ id: 'alert-9', title: 'Alert: Paid drop', origin: 'alert', messages: [], actions: [] })
        : url === '/api/agent/conversations/chat-9'
          ? json({ id: 'chat-9', title: 'Chat', origin: 'chat', messages: [], actions: [] })
          : json({}, 404),
    );
    renderOpen();
    act(() => openAgent({ conversationId: 'alert-9' }));
    expect(await screen.findByText('Ask about this alert, for example: Why did this alert fire?')).toBeTruthy();
    expect(screen.queryByText(/Ask about your funnels, orders, pages and ads/)).toBeNull();
    act(() => openAgent({ conversationId: 'chat-9' }));
    expect(await screen.findByText(/Ask about your funnels, orders, pages and ads/)).toBeTruthy();
    expect(screen.queryByText(/Ask about this alert/)).toBeNull();
  });

  it('an open request made before the panel mounts still opens it on that conversation', async () => {
    mockFetch((url) =>
      url === '/api/agent/conversations/alert-2'
        ? json({ id: 'alert-2', title: 'Alert', messages: [{ role: 'assistant', content: 'Early hello', trace: null }], actions: [] })
        : json({}, 404),
    );
    openAgent({ conversationId: 'alert-2', prompt: 'Why?' });
    render(<AgentPanel context={FUNNEL} canUse canConfigure={false} />);
    await screen.findByText('Early hello');
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('alert-2');
  });

  it('reopening the loaded conversation keeps messages and typed text', async () => {
    mockFetch(() => json({ id: 'alert-3', title: 'Alert', messages: [{ role: 'assistant', content: 'Kept', trace: null }], actions: [] }));
    renderOpen();
    act(() => openAgent({ conversationId: 'alert-3', prompt: 'Why?' }));
    await screen.findByText('Kept');
    const box = screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'my own question' } });
    act(() => openAgent({ conversationId: 'alert-3', prompt: 'Why?' }));
    expect(screen.getByText('Kept')).toBeTruthy();
    expect((screen.getByPlaceholderText(/ask about/i) as HTMLTextAreaElement).value).toBe('my own question');
  });
});

describe('AgentPanel uncovered pages suggestion', () => {
  const suggestion = (over: Record<string, unknown> = {}) => ({
    kind: 'uncovered_pages',
    count: 3,
    pageNames: ['Summer LP', 'Winter LP', 'Quiz'],
    promptNames: ['Summer LP', 'Winter LP', 'Quiz'],
    ...over,
  });

  function routes(s: unknown) {
    mockFetch((url, init) => {
      if (url === '/api/agent/suggestions') return json({ suggestion: s });
      if (url === '/api/agent/suggestions/dismiss') return json({ dismissed: true });
      if (url === '/api/agent/conversations/goal-conv') {
        return json({ id: 'goal-conv', title: 'Keep pages healthy', messages: [{ role: 'assistant', content: 'Goal started.', trace: null }], actions: [] });
      }
      if (url === '/api/agent/chat' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return ndjson([{ type: 'conversation', id: body.conversationId ?? 'new-conv' }, { type: 'start' }, { type: 'done', explanation: 'On it.', truncated: false, timedOut: false }]);
      }
      return json({}, 404);
    });
  }

  it('shows one line above the composer and adds the pages to the goal in its conversation', async () => {
    routes(suggestion({ goal: { id: 'g1', text: 'Keep pages healthy', conversationId: 'goal-conv' } }));
    sessionStorage.setItem('autonnel:agent:conversation', 'other-conv');
    renderOpen({ canWatch: true });
    expect(await screen.findByText('3 live pages have no guard.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to Keep pages healthy' }));
    await screen.findByText('On it.');
    expect(chatBodies()).toEqual([
      expect.objectContaining({ conversationId: 'goal-conv', message: 'Cover these live pages in this goal: Summer LP, Winter LP, Quiz' }),
    ]);
    expect(screen.getByText('Goal started.')).toBeTruthy();
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('goal-conv');
    expect(screen.queryByText('3 live pages have no guard.')).toBeNull();
    expect(fetchMock.mock.calls.some(([u, i]) => String(u) === '/api/agent/suggestions/dismiss' && (i as RequestInit)?.method === 'POST')).toBe(true);
  });

  it('falls back to a new conversation when the goal conversation is gone', async () => {
    routes(suggestion({ goal: { id: 'g1', text: 'Keep pages healthy', conversationId: 'deleted-conv' } }));
    renderOpen({ canWatch: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Add to Keep pages healthy' }));
    await screen.findByText('On it.');
    const [body] = chatBodies();
    expect(body.conversationId).toBeUndefined();
    expect(body.message).toBe('Look after my live landing pages. These have no guard yet: Summer LP, Winter LP, Quiz');
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('new-conv');
  });

  it('without a goal asks the assistant in a new conversation', async () => {
    routes(suggestion({ count: 25 }));
    sessionStorage.setItem('autonnel:agent:conversation', 'other-conv');
    renderOpen({ canWatch: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Ask the assistant' }));
    await screen.findByText('On it.');
    const [body] = chatBodies();
    expect(body.conversationId).toBeUndefined();
    expect(body.message).toBe('Look after my live landing pages. These have no guard yet: Summer LP, Winter LP, Quiz and 22 more');
    expect(sessionStorage.getItem('autonnel:agent:conversation')).toBe('new-conv');
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/agent/suggestions/dismiss')).toBe(true);
  });

  it('dismiss hides the line and tells the server', async () => {
    routes(suggestion({ count: 1, pageNames: ['Quiz'], promptNames: ['Quiz'] }));
    renderOpen({ canWatch: true });
    expect(await screen.findByText('1 live page has no guard.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('1 live page has no guard.')).toBeNull());
    expect(fetchMock.mock.calls.some(([u, i]) => String(u) === '/api/agent/suggestions/dismiss' && (i as RequestInit)?.method === 'POST')).toBe(true);
  });

  it('does not ask for suggestions without the watch and page permissions', async () => {
    routes(suggestion());
    renderOpen();
    await screen.findByPlaceholderText(/ask about/i);
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/agent/suggestions')).toBe(false);
    expect(screen.queryByText(/have no guard/)).toBeNull();
  });
});

describe('AgentPanel on a phone', () => {
  const setScreen = (w: number) => Object.defineProperty(window.screen, 'width', { configurable: true, value: w });
  const overflow = () => [document.documentElement.style.overflow, document.body.style.overflow];
  afterEach(() => {
    setScreen(1440);
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';
  });

  it('locks the page behind the open panel even when a wide page already widened the layout', async () => {
    setScreen(390);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 });
    mockFetch(() => json({}));
    renderOpen();
    await screen.findByPlaceholderText(/ask about/i);
    expect(overflow()).toEqual(['hidden', 'hidden']);
    fireEvent.click(screen.getByRole('button', { name: 'Close assistant' }));
    await waitFor(() => expect(overflow()).toEqual(['', '']));
  });

  it('leaves the page alone on a wide screen', async () => {
    mockFetch(() => json({}));
    renderOpen();
    await screen.findByPlaceholderText(/ask about/i);
    expect(overflow()).toEqual(['', '']);
  });
});
