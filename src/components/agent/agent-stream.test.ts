import { describe, expect, it, vi } from 'vitest';
import { AgentRequestError, cancelAgentAction, readNdjson, streamAgentAction, streamAgentChat } from './agent-stream';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

async function collect<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

describe('readNdjson', () => {
  it('parses split NDJSON chunks', async () => {
    const events = await collect(readNdjson(streamOf([
      '{"type":"start"}\n{"type":"text-de',
      'lta","delta":"Hel',
      'lo"}\n\nnot json\n{"type":"done","explanation":"Hello"}',
    ])));
    expect(events).toEqual([
      { type: 'start' },
      { type: 'text-delta', delta: 'Hello' },
      { type: 'done', explanation: 'Hello' },
    ]);
  });
});

describe('streamAgentChat', () => {
  const body = { message: 'hi', context: { kind: 'none' as const, path: '/' } };

  it('yields the conversation id', async () => {
    const fetchImpl = vi.fn(async () => new Response(streamOf([
      '{"type":"conversation","id":"conv-1"}\n{"type":"start"}\n',
    ]), { status: 200, headers: { 'content-type': 'application/x-ndjson' } }));
    const events = await collect(streamAgentChat(body, { fetchImpl }));
    expect(events[0]).toEqual({ type: 'conversation', id: 'conv-1' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/agent/chat');
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it('throws a typed error before the stream starts', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'nope', code: 'LLM_NOT_CONFIGURED' }), { status: 412 }));
    const error = await collect(streamAgentChat(body, { fetchImpl })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentRequestError);
    expect(error).toMatchObject({ status: 412, code: 'LLM_NOT_CONFIGURED', message: 'nope' });
  });
});

const ACTION = {
  id: 'a1',
  tool: 'update_funnel',
  title: 'Update funnel Summer Sale',
  args: { funnelId: 'f1' },
  preview: null,
  destructive: false,
  status: 'done',
  error: null,
  expiresAt: '2026-12-02T01:00:00.000Z',
};

describe('streamAgentAction', () => {
  it('posts to the run endpoint and yields the action result first', async () => {
    const fetchImpl = vi.fn(async () => new Response(streamOf([
      `${JSON.stringify({ type: 'action-result', action: ACTION })}\n{"type":"start"}\n`,
    ]), { status: 200 }));
    const events = await collect(streamAgentAction('a1', { fetchImpl }));
    expect(events).toEqual([{ type: 'action-result', action: ACTION }, { type: 'start' }]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/agent/actions/a1/run');
    expect(init.method).toBe('POST');
  });

  it('throws a typed error before the stream starts', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'This change expired' }), { status: 410 }));
    const error = await collect(streamAgentAction('a1', { fetchImpl })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentRequestError);
    expect(error).toMatchObject({ status: 410, message: 'This change expired' });
  });
});

describe('cancelAgentAction', () => {
  it('returns the cancelled action', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ action: { ...ACTION, status: 'cancelled' } }), { status: 200 }));
    await expect(cancelAgentAction('a1', { fetchImpl })).resolves.toMatchObject({ id: 'a1', status: 'cancelled' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/agent/actions/a1/cancel');
    expect(init.method).toBe('POST');
  });

  it('throws the server error', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'Already decided' }), { status: 409 }));
    await expect(cancelAgentAction('a1', { fetchImpl })).rejects.toMatchObject({ status: 409, message: 'Already decided' });
  });
});
