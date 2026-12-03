import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Composer } from '@/components/ai-panel/Composer';
import { ChatHistoryList, type SessionSummary } from '@/components/ai-panel/ChatHistoryList';
import type { AiPanelAdapter } from '@/components/ai-panel/types';
import type { AgentActionView, AgentPageContext, ToolTrace } from '@/lib/agent/types';
import type { SuggestionWire } from '@/lib/agent/goals/suggestions';
import {
  AgentRequestError,
  cancelAgentAction,
  streamAgentAction,
  streamAgentChat,
  type AgentChatRequest,
  type AgentStreamEvent,
} from './agent-stream';
import {
  AgentMessages,
  applyAgentEvent,
  attachAction,
  storedToMessage,
  toolLabel,
  type AgentMessage,
  type AgentTimeline,
} from './AgentMessages';
import { AGENT_OPEN_EVENT, AGENT_TOGGLE_EVENT, takePendingOpen, type OpenAgentDetail } from './open-agent';

export const CONVERSATION_KEY = 'autonnel:agent:conversation';
export const OPEN_KEY = 'autonnel:agent:open';
const TITLE_CHARS = 80;
const RATE_LIMITED = 'Too many questions, try again in a minute';

interface AgentPanelProps {
  context: AgentPageContext;
  canUse: boolean;
  canConfigure: boolean;
  // Agent: Watches and Pages: the panel offers to guard live pages no watch covers.
  canWatch?: boolean;
}

interface StoredConversation {
  id: string;
  title: string;
  origin?: 'chat' | 'alert';
  messages: Array<{ role: 'user' | 'assistant'; content: string; trace: ToolTrace[] | null }>;
  actions?: AgentActionView[];
}

type SetupNotice = { message: string };

function readSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // storage unavailable (private mode, blocked site data)
  }
}

function setupMessage(code: string | undefined): string | null {
  if (code === 'LLM_NOT_CONFIGURED') return 'The assistant has no model yet.';
  if (code === 'MODEL_NO_TOOLS') return 'The assistant model has not passed the tool check. Choose and save a model in Settings → Agent.';
  return null;
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

const byId = (actions: AgentActionView[]) => Object.fromEntries(actions.map((a) => [a.id, a]));

function suggestionNames(s: SuggestionWire): string {
  const rest = s.count - s.promptNames.length;
  return `${s.promptNames.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

// Below Tailwind's `sm` the panel is full width.
const PHONE_MAX_WIDTH = 640;

const composerAdapter ={ placeholder: 'Ask about your funnels, orders, pages...' } as unknown as AiPanelAdapter;

export default function AgentPanel({ context, canUse, canConfigure, canWatch = false }: AgentPanelProps) {
  const [open, setOpen] = useState(() => readSession(OPEN_KEY) === '1');
  const [activeContext, setActiveContext] = useState<AgentPageContext>(context);
  const [contextAttached, setContextAttached] = useState(true);
  const [conversationId, setConversationId] = useState<string | null>(() => readSession(CONVERSATION_KEY));
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [origin, setOrigin] = useState<'chat' | 'alert'>('chat');
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [actions, setActions] = useState<Record<string, AgentActionView>>({});
  const [deciding, setDeciding] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<SetupNotice | null>(null);
  const [view, setView] = useState<'chat' | 'history'>('chat');
  const [history, setHistory] = useState<SessionSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [suggestion, setSuggestion] = useState<SuggestionWire | null>(null);
  const suggestionRequested = useRef(false);

  const conversationIdRef = useRef<string | null>(conversationId);
  conversationIdRef.current = conversationId;
  const panelRef = useRef<HTMLElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef<AgentTimeline>({ segments: [] });
  const decidingRef = useRef(false);
  const [, forceRender] = useState(0);
  const bumpTimeline = useCallback((mutate: (cur: AgentTimeline) => AgentTimeline) => {
    streamingRef.current = mutate(streamingRef.current);
    forceRender((n) => n + 1);
  }, []);

  useEffect(() => setActiveContext(context), [context]);

  useEffect(() => {
    writeSession(OPEN_KEY, open ? '1' : '0');
  }, [open]);

  // On a phone the panel covers the page; a page wider than the screen would otherwise widen the
  // layout viewport, and the full-width panel with it, so the chat scrolls sideways.
  useEffect(() => {
    // innerWidth is the widened layout width there, so the screen decides.
    if (!open || Math.min(window.innerWidth, window.screen?.width || Infinity) >= PHONE_MAX_WIDTH) return;
    const locked = [document.documentElement, document.body];
    const previous = locked.map((el) => el.style.overflow);
    for (const el of locked) el.style.overflow = 'hidden';
    return () => {
      locked.forEach((el, i) => {
        el.style.overflow = previous[i];
      });
    };
  }, [open]);

  const rememberConversation = useCallback((id: string | null) => {
    setConversationId(id);
    setLoadedId(id);
    writeSession(CONVERSATION_KEY, id);
  }, []);

  useEffect(() => {
    if (!canUse) return;
    const applyOpen = (detail: OpenAgentDetail) => {
      if (detail.context) {
        setActiveContext(detail.context);
        setContextAttached(true);
      }
      if (detail.prompt) {
        const suggestion = detail.prompt;
        setPrompt((current) => (current.trim() ? current : suggestion));
      }
      if (detail.conversationId && detail.conversationId !== conversationIdRef.current) {
        abortRef.current?.abort();
        conversationIdRef.current = detail.conversationId;
        setConversationId(detail.conversationId);
        setLoadedId(null);
        writeSession(CONVERSATION_KEY, detail.conversationId);
        setTitle(null);
        setOrigin('chat');
        setMessages([]);
        setActions({});
        setNotice(null);
      }
      setView('chat');
      setOpen(true);
    };
    const onOpen = (e: Event) => {
      takePendingOpen();
      applyOpen((e as CustomEvent<OpenAgentDetail>).detail ?? {});
    };
    const pending = takePendingOpen();
    if (pending) applyOpen(pending);
    const onToggle = () => setOpen((o) => !o);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'j') return;
      if (isEditable(e.target) && !panelRef.current?.contains(e.target as Node)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener(AGENT_OPEN_EVENT, onOpen);
    window.addEventListener(AGENT_TOGGLE_EVENT, onToggle);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(AGENT_OPEN_EVENT, onOpen);
      window.removeEventListener(AGENT_TOGGLE_EVENT, onToggle);
      window.removeEventListener('keydown', onKey);
    };
  }, [canUse]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const loadConversation = useCallback(async (id: string): Promise<boolean> => {
    setLoadedId(id);
    try {
      const res = await fetch(`/api/agent/conversations/${encodeURIComponent(id)}`);
      if (res.status === 404) {
        rememberConversation(null);
        return false;
      }
      if (!res.ok) return false;
      const data = (await res.json()) as StoredConversation;
      setTitle(data.title);
      setOrigin(data.origin ?? 'chat');
      setMessages(data.messages.map(storedToMessage));
      setActions(byId(data.actions ?? []));
      return true;
    } catch {
      // keep the id; the next open retries
      setLoadedId(null);
      return false;
    }
  }, [rememberConversation]);

  useEffect(() => {
    if (canUse && open && conversationId && loadedId !== conversationId) void loadConversation(conversationId);
  }, [canUse, open, conversationId, loadedId, loadConversation]);

  // An open state restored from sessionStorage must not steal focus on every navigation.
  const restoredOpenRef = useRef(open);
  useEffect(() => {
    if (!open || view !== 'chat') return;
    if (restoredOpenRef.current) {
      restoredOpenRef.current = false;
      return;
    }
    panelRef.current?.querySelector('textarea')?.focus();
  }, [open, view]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages]);

  const putAction = useCallback((action: AgentActionView) => setActions((prev) => ({ ...prev, [action.id]: action })), []);

  const consumeStream = useCallback(async (
    open: (signal: AbortSignal) => AsyncGenerator<AgentStreamEvent>,
    onRequestError: (error: unknown) => void,
    question?: string,
  ) => {
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setGenerating(true);
    setNotice(null);
    streamingRef.current = { segments: [] };
    forceRender((n) => n + 1);

    const append = (msg: AgentMessage) => setMessages((prev) => [...prev, msg]);
    let doneText: string | null = null;
    let truncated = false;
    let errorText: string | null = null;
    let streaming = false;
    try {
      for await (const evt of open(abort.signal)) {
        streaming = true;
        switch (evt.type) {
          case 'conversation':
            if (evt.id !== conversationIdRef.current) {
              rememberConversation(evt.id);
              if (question) setTitle(question.slice(0, TITLE_CHARS));
            }
            break;
          case 'text-delta':
            if (evt.delta) bumpTimeline((t) => applyAgentEvent(t, { type: 'text-delta', delta: evt.delta }));
            break;
          case 'tool-call':
            bumpTimeline((t) => applyAgentEvent(t, { type: 'tool-call', toolName: evt.toolName, input: evt.input, label: toolLabel(evt.toolName) }));
            break;
          case 'tool-result':
            bumpTimeline((t) => applyAgentEvent(t, { type: 'tool-result', toolName: evt.toolName, summary: evt.summary, ms: evt.ms }));
            break;
          case 'tool-error':
            bumpTimeline((t) => applyAgentEvent(t, { type: 'tool-error', toolName: evt.toolName, error: evt.error || 'tool error' }));
            break;
          case 'confirm':
          case 'applied':
            putAction(evt.action);
            bumpTimeline((t) => attachAction(t, evt.action));
            break;
          case 'action-result':
            putAction(evt.action);
            break;
          case 'done': {
            const note = evt.timedOut ? 'Stopped after the time limit.' : evt.truncated ? 'Stopped after the step limit.' : '';
            doneText = evt.explanation ?? '';
            truncated = Boolean(evt.truncated);
            if (note) bumpTimeline((t) => applyAgentEvent(t, { type: 'text-delta', delta: `\n\n_${note}_` }));
            break;
          }
          case 'error':
            errorText = evt.error || 'The assistant failed to answer.';
            break;
        }
      }
      const timeline = streamingRef.current;
      if (errorText) append({ role: 'assistant', text: errorText, error: true, timeline });
      else if (doneText !== null) append({ role: 'assistant', text: doneText, timeline, ...(truncated ? { continuable: true } : {}) });
      else if (!abort.signal.aborted) append({ role: 'assistant', text: 'The answer stopped early. Try again.', error: true, timeline });
    } catch (error) {
      if (abort.signal.aborted) return;
      if (!streaming) onRequestError(error);
      else append({ role: 'assistant', text: `Network error: ${error instanceof Error ? error.message : 'request failed'}.`, error: true, timeline: streamingRef.current });
    } finally {
      if (abortRef.current === abort) {
        abortRef.current = null;
        streamingRef.current = { segments: [] };
        setGenerating(false);
      }
    }
  }, [conversationId, rememberConversation, bumpTimeline, putAction]);

  // `target` sends into that conversation (null: a new one) before the state update has rendered.
  const runTurn = useCallback((question: string, target?: string | null) => {
    const targetId = target === undefined ? conversationId : target;
    const request: AgentChatRequest = {
      ...(targetId ? { conversationId: targetId } : {}),
      message: question,
      context: contextAttached ? activeContext : { kind: 'none', path: activeContext.path },
    };
    const append = (msg: AgentMessage) => setMessages((prev) => [...prev, msg]);
    return consumeStream((signal) => streamAgentChat(request, { signal }), (error) => {
      if (error instanceof AgentRequestError) {
        const setup = error.status === 412 ? setupMessage(error.code) : null;
        if (setup) setNotice({ message: setup });
        else if (error.status === 429) append({ role: 'assistant', text: RATE_LIMITED, error: true });
        else if (error.status === 404 && request.conversationId) {
          rememberConversation(null);
          append({ role: 'assistant', text: 'This conversation no longer exists. Ask again to start a new one.', error: true });
        } else append({ role: 'assistant', text: error.message, error: true });
      } else {
        append({ role: 'assistant', text: `Network error: ${error instanceof Error ? error.message : 'request failed'}.`, error: true });
      }
    }, question);
  }, [conversationId, contextAttached, activeContext, rememberConversation, consumeStream]);

  const sendText = useCallback((question: string, target?: string | null) => {
    if (!question || generating || decidingRef.current) return;
    setMessages((prev) => [...prev.map((m) => (m.continuable ? { ...m, continuable: false } : m)), { role: 'user', text: question }]);
    void runTurn(question, target);
  }, [generating, runTurn]);

  const send = useCallback(() => {
    const question = prompt.trim();
    if (!question || generating) return;
    setPrompt('');
    sendText(question);
  }, [prompt, generating, sendText]);

  const retry = useCallback(() => {
    if (generating || decidingRef.current) return;
    const last = messages[messages.length - 1];
    const question = messages[messages.length - 2];
    if (last?.role !== 'assistant' || question?.role !== 'user') return;
    setMessages(messages.slice(0, -1));
    void runTurn(question.text);
  }, [generating, messages, runTurn]);

  // 410 marks the card expired; 409 means it was decided elsewhere, so the stored status is reloaded.
  const actionFailed = useCallback(async (id: string, error: unknown) => {
    const message = error instanceof AgentRequestError
      ? (error.status === 429 ? RATE_LIMITED : error.message)
      : `Network error: ${error instanceof Error ? error.message : 'request failed'}.`;
    const setup = error instanceof AgentRequestError && error.status === 412 ? setupMessage(error.code) : null;
    if (setup) setNotice({ message: setup });
    const status = error instanceof AgentRequestError && error.status === 410 ? 'expired' : undefined;
    setActions((prev) => prev[id] ? { ...prev, [id]: { ...prev[id], error: message, ...(status ? { status } : {}) } } : prev);
    if (!(error instanceof AgentRequestError && error.status === 409) || !conversationId) return;
    try {
      const res = await fetch(`/api/agent/conversations/${encodeURIComponent(conversationId)}`);
      if (!res.ok) return;
      const data = (await res.json()) as StoredConversation;
      const fresh = (data.actions ?? []).find((a) => a.id === id);
      if (fresh) putAction(fresh);
    } catch {
      // keep the error on the card
    }
  }, [conversationId, putAction]);

  const decide = useCallback(async (work: () => Promise<void>) => {
    if (decidingRef.current || generating) return;
    decidingRef.current = true;
    setDeciding(true);
    try {
      await work();
    } finally {
      decidingRef.current = false;
      setDeciding(false);
    }
  }, [generating]);

  const runAction = useCallback((id: string) => {
    void decide(() => consumeStream((signal) => streamAgentAction(id, { signal }), (error) => void actionFailed(id, error)));
  }, [decide, consumeStream, actionFailed]);

  const cancelAction = useCallback((id: string) => {
    void decide(async () => {
      try {
        putAction(await cancelAgentAction(id));
      } catch (error) {
        await actionFailed(id, error);
      }
    });
  }, [decide, putAction, actionFailed]);

  const newChat = useCallback(() => {
    abortRef.current?.abort();
    rememberConversation(null);
    setTitle(null);
    setOrigin('chat');
    setMessages([]);
    setActions({});
    setNotice(null);
    setContextAttached(true);
    setView('chat');
  }, [rememberConversation]);

  const showHistory = useCallback(async () => {
    if (view === 'history') {
      setView('chat');
      return;
    }
    setView('history');
    setHistoryLoading(true);
    try {
      const res = await fetch('/api/agent/conversations');
      const data = res.ok ? ((await res.json()) as { conversations: SessionSummary[] }) : { conversations: [] };
      setHistory(data.conversations);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [view]);

  const openConversation = useCallback((id: string) => {
    abortRef.current?.abort();
    setConversationId(id);
    writeSession(CONVERSATION_KEY, id);
    setOrigin('chat');
    setMessages([]);
    setActions({});
    setNotice(null);
    setView('chat');
    void loadConversation(id);
  }, [loadConversation]);

  const deleteConversation = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/agent/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) return;
    } catch {
      return;
    }
    setHistory((prev) => prev.filter((c) => c.id !== id));
    if (id === conversationId) newChat();
  }, [conversationId, newChat]);

  useEffect(() => {
    if (!canUse || !canWatch || !open || suggestionRequested.current) return;
    suggestionRequested.current = true;
    void (async () => {
      try {
        const res = await fetch('/api/agent/suggestions');
        if (!res.ok) return;
        setSuggestion(((await res.json()) as { suggestion: SuggestionWire | null }).suggestion);
      } catch {
        // best effort: the line simply does not show
      }
    })();
  }, [canUse, canWatch, open]);

  const acceptSuggestion = useCallback(async () => {
    if (!suggestion || generating || decidingRef.current) return;
    setSuggestion(null);
    void fetch('/api/agent/suggestions/dismiss', { method: 'POST' }).catch(() => {});
    const names = suggestionNames(suggestion);
    const askInNewChat = () => {
      newChat();
      conversationIdRef.current = null;
      sendText(`Look after my live landing pages. These have no guard yet: ${names}`, null);
    };
    const goalConversation = suggestion.goal?.conversationId;
    if (!goalConversation) return askInNewChat();
    abortRef.current?.abort();
    conversationIdRef.current = goalConversation;
    setConversationId(goalConversation);
    writeSession(CONVERSATION_KEY, goalConversation);
    setOrigin('chat');
    setMessages([]);
    setActions({});
    setNotice(null);
    setView('chat');
    if (!(await loadConversation(goalConversation))) return askInNewChat();
    sendText(`Cover these live pages in this goal: ${names}`, goalConversation);
  }, [suggestion, generating, newChat, sendText, loadConversation]);

  const dismissSuggestion = useCallback(() => {
    setSuggestion(null);
    void fetch('/api/agent/suggestions/dismiss', { method: 'POST' }).catch(() => {});
  }, []);

  if (!canUse || !open) return null;

  const showChip = contextAttached && activeContext.kind !== 'none';
  const chipLabel = activeContext.label || activeContext.id || activeContext.kind;
  const headerButton =
    'inline-flex items-center justify-center h-7 px-2 rounded-md text-[12.5px] text-ds-slate hover:text-ds-ink hover:bg-ds-surface2';

  return (
    <aside
      ref={panelRef}
      aria-label="Assistant"
      className="fixed inset-y-0 right-0 z-40 w-full sm:w-[420px] flex flex-col bg-ds-card border-l border-ds-line shadow-[0_8px_24px_rgba(17,24,39,.12)] font-ds-sans"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <header className="h-[52px] shrink-0 flex items-center gap-1 px-3 border-b border-ds-line">
        <h2 className="flex-1 min-w-0 truncate text-[13.5px] font-semibold text-ds-ink">{title || 'Assistant'}</h2>
        <button type="button" className={headerButton} onClick={() => void showHistory()} aria-pressed={view === 'history'}>
          History
        </button>
        <button type="button" className={headerButton} onClick={newChat}>
          New chat
        </button>
        <button type="button" className={headerButton} onClick={() => setOpen(false)} aria-label="Close assistant">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      {view === 'history' ? (
        <ChatHistoryList
          sessions={history}
          currentSessionId={conversationId}
          loading={historyLoading}
          onOpen={openConversation}
          onDelete={(id) => void deleteConversation(id)}
        />
      ) : (
        <div className="autonnel-puck-ai-panel" style={{ flex: 1, minHeight: 0, height: 'auto' }}>
          {messages.length === 0 && Object.keys(actions).length === 0 && !generating ? (
            <div className="flex-1 px-4 py-6 text-[13px] leading-relaxed text-ds-muted">
              {origin === 'alert' ? (
                'Ask about this alert, for example: Why did this alert fire?'
              ) : (
                <>
                  Ask about your funnels, orders, pages and ads. The assistant reads live data with your permissions and
                  changes something only after you click Run on its proposal.
                </>
              )}
            </div>
          ) : (
            <AgentMessages
              messages={messages}
              generating={generating}
              streamingTimeline={streamingRef.current}
              messagesEndRef={messagesEndRef}
              onRetry={retry}
              onContinue={() => sendText('Continue')}
              actions={actions}
              busy={generating || deciding}
              onRun={runAction}
              onCancel={cancelAction}
            />
          )}
          {notice && (
            <div className="mx-3 mb-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">
              {notice.message}{' '}
              {canConfigure ? (
                <a href="/settings/agent" className="font-semibold underline">
                  Open Settings → Agent
                </a>
              ) : (
                'Ask an administrator to choose a model in Settings → Agent.'
              )}
            </div>
          )}
          {suggestion && (
            <div className="mx-3 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-ds-line bg-ds-surface2 px-3 py-2 text-[12.5px] text-ds-slate">
              <span className="text-ds-ink">
                {suggestion.count === 1 ? '1 live page has no guard.' : `${suggestion.count} live pages have no guard.`}
              </span>
              <button
                type="button"
                className="max-w-[220px] truncate font-semibold text-ds-ink underline disabled:opacity-50"
                disabled={generating || deciding}
                onClick={() => void acceptSuggestion()}
              >
                {suggestion.goal ? `Add to ${suggestion.goal.text}` : 'Ask the assistant'}
              </button>
              <button type="button" className="text-ds-slate hover:text-ds-ink" onClick={dismissSuggestion}>
                Dismiss
              </button>
            </div>
          )}
          {showChip && (
            <div className="mx-3 mb-1 inline-flex items-center gap-1.5 self-start max-w-[calc(100%-24px)] rounded-full border border-ds-line bg-ds-surface2 pl-2.5 pr-1 py-0.5 text-[12px] text-ds-slate">
              <span className="shrink-0">Looking at:</span>
              <span className="truncate font-medium text-ds-ink">{chipLabel}</span>
              <button
                type="button"
                onClick={() => setContextAttached(false)}
                aria-label="Remove page context"
                className="shrink-0 w-5 h-5 inline-flex items-center justify-center rounded-full hover:bg-ds-line"
              >
                ×
              </button>
            </div>
          )}
          <Composer
            adapter={composerAdapter}
            capabilities={{}}
            selectionLabel={null}
            onClearSelection={() => {}}
            autoGenerateImages={false}
            setAutoGenerateImages={() => {}}
            showTray={false}
            pendingImages={[]}
            uploading={false}
            error={null}
            removePendingImage={() => {}}
            llmLoading={false}
            llmConfigured
            prompt={prompt}
            setPrompt={setPrompt}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            onPaste={() => {}}
            generating={generating || deciding}
            textModels={null}
            selectedModel=""
            setSelectedModel={() => {}}
            canSend={!generating && !deciding && prompt.trim().length > 0}
            onSend={send}
          />
        </div>
      )}
    </aside>
  );
}
