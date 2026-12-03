import type { AgentActionView, AgentPageContext } from '@/lib/agent/types';

export const AGENT_CHAT_ENDPOINT = '/api/agent/chat';

export type AgentStreamEvent =
  | { type: 'conversation'; id: string }
  | { type: 'start' }
  | { type: 'ping' }
  | { type: 'step-start' }
  | { type: 'text-delta'; delta: string }
  | { type: 'tool-call'; toolName: string; input: unknown }
  | { type: 'tool-result'; toolName: string; summary?: string; ms?: number }
  | { type: 'tool-error'; toolName: string; error: string }
  | { type: 'done'; explanation: string; truncated?: boolean; timedOut?: boolean }
  | { type: 'error'; error: string }
  | { type: 'confirm'; action: AgentActionView }
  | { type: 'applied'; action: AgentActionView }
  | { type: 'action-result'; action: AgentActionView };

export interface AgentChatRequest {
  conversationId?: string;
  message: string;
  context: AgentPageContext;
}

export class AgentRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AgentRequestError';
  }
}

export async function* readNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<{ type: string; [k: string]: unknown }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return null;
    try {
      const value = JSON.parse(trimmed) as unknown;
      return value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string'
        ? (value as { type: string; [k: string]: unknown })
        : null;
    } catch {
      return null;
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const event = parse(line);
        if (event) yield event;
      }
    }
    const last = parse(buffer + decoder.decode());
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

type RequestOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch };

async function requestError(res: Response): Promise<AgentRequestError> {
  let parsed: { error?: string; code?: string } = {};
  try {
    parsed = (await res.json()) as { error?: string; code?: string };
  } catch {
    // non-JSON error body
  }
  return new AgentRequestError(parsed.error ?? `Server returned HTTP ${res.status}`, res.status, parsed.code);
}

async function* streamPost(url: string, body: unknown, options: RequestOptions): AsyncGenerator<AgentStreamEvent> {
  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: options.signal,
  });
  if (!res.ok) throw await requestError(res);
  if (!res.body) throw new AgentRequestError('Empty response from server', res.status);
  for await (const event of readNdjson(res.body)) yield event as AgentStreamEvent;
}

export function streamAgentChat(request: AgentChatRequest, options: RequestOptions = {}): AsyncGenerator<AgentStreamEvent> {
  return streamPost(AGENT_CHAT_ENDPOINT, request, options);
}

const actionUrl = (id: string, verb: 'run' | 'cancel') => `/api/agent/actions/${encodeURIComponent(id)}/${verb}`;

export function streamAgentAction(id: string, options: RequestOptions = {}): AsyncGenerator<AgentStreamEvent> {
  return streamPost(actionUrl(id, 'run'), undefined, options);
}

export async function cancelAgentAction(id: string, options: RequestOptions = {}): Promise<AgentActionView> {
  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(actionUrl(id, 'cancel'), { method: 'POST', signal: options.signal });
  if (!res.ok) throw await requestError(res);
  return ((await res.json()) as { action: AgentActionView }).action;
}
