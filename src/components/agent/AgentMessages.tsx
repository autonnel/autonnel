import React from 'react';
import ReactMarkdown from 'react-markdown';
import { ToolEntry } from '@/components/ai-panel/ToolEntry';
import { applyTimelineEvent, type AssistantTimeline, type Segment, type TimelineEvent } from '@/components/ai-panel/timeline';
import type { AgentActionView, ToolTrace } from '@/lib/agent/types';
import { ActionCard } from './ActionCard';

export type AgentSegment = Segment | { kind: 'action'; actionId: string };
export type AgentTimeline = { segments: AgentSegment[] };

export interface AgentMessage {
  role: 'user' | 'assistant';
  text: string;
  error?: boolean;
  timeline?: AgentTimeline;
  continuable?: boolean;
}

export const toolLabel = (toolName: string) => toolName.replace(/_/g, ' ');

// Action segments are opaque to the shared reducer: it only inspects text and running tool segments.
export function applyAgentEvent(timeline: AgentTimeline, event: TimelineEvent): AgentTimeline {
  return applyTimelineEvent(timeline as AssistantTimeline, event) as AgentTimeline;
}

// The write tool's running step becomes the card.
export function attachAction(timeline: AgentTimeline, action: AgentActionView): AgentTimeline {
  const segments = timeline.segments.slice();
  const card: AgentSegment = { kind: 'action', actionId: action.id };
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i];
    if (s.kind === 'tool' && s.toolName === action.tool && s.status === 'running') {
      segments[i] = card;
      return { segments };
    }
  }
  return { segments: [...segments, card] };
}

export function storedToMessage(m: { role: 'user' | 'assistant'; content: string; trace: ToolTrace[] | null }): AgentMessage {
  if (m.role === 'user' || !m.trace?.length) return { role: m.role, text: m.content };
  const segments: AgentSegment[] = m.trace.map((t): AgentSegment => t.actionId
    ? { kind: 'action', actionId: t.actionId }
    : {
      kind: 'tool',
      toolName: t.toolName,
      label: toolLabel(t.toolName),
      status: t.ok ? 'done' : 'error',
      ...(t.ok ? { summary: t.summary } : { errorMessage: t.summary }),
      ms: t.ms,
    });
  if (m.content) segments.push({ kind: 'text', text: m.content });
  return { role: 'assistant', text: m.content, timeline: { segments } };
}

const actionIds = (timeline?: AgentTimeline) =>
  (timeline?.segments ?? []).flatMap((s) => (s.kind === 'action' ? [s.actionId] : []));

const hasText = (timeline?: AgentTimeline) =>
  timeline?.segments.some((s) => s.kind === 'text' && s.text.trim().length > 0) ?? false;

const smallButton =
  'mt-2 inline-flex items-center gap-1.5 rounded-md border border-ds-line bg-ds-card px-2.5 py-1 text-[12px] font-semibold text-ds-slate hover:text-ds-ink disabled:opacity-50 disabled:cursor-not-allowed';

interface CardHandlers {
  actions: Record<string, AgentActionView>;
  busy: boolean;
  onRun(id: string): void;
  onCancel(id: string): void;
}

function Card({ action, cards }: { action: AgentActionView; cards: CardHandlers }) {
  return (
    <ActionCard
      action={action}
      busy={cards.busy}
      onRun={() => cards.onRun(action.id)}
      onCancel={() => cards.onCancel(action.id)}
    />
  );
}

function Timeline({ timeline, cards }: { timeline: AgentTimeline; cards: CardHandlers }) {
  return (
    <>
      {timeline.segments.map((seg, i) => {
        if (seg.kind === 'text') {
          return (
            <div key={i} className="autonnel-puck-ai-panel__markdown">
              <ReactMarkdown>{seg.text}</ReactMarkdown>
            </div>
          );
        }
        if (seg.kind === 'tool') return <ToolEntry key={i} segment={seg} />;
        const action = cards.actions[seg.actionId];
        return action ? <Card key={i} action={action} cards={cards} /> : null;
      })}
    </>
  );
}

interface AgentMessagesProps extends CardHandlers {
  messages: AgentMessage[];
  generating: boolean;
  streamingTimeline: AgentTimeline;
  messagesEndRef: React.RefObject<HTMLDivElement>;
  onRetry(): void;
  onContinue(): void;
}

export function AgentMessages({ messages, generating, streamingTimeline, messagesEndRef, onRetry, onContinue, ...cards }: AgentMessagesProps) {
  // A change the timeline does not show (its turn failed to save) must still be visible and decidable.
  const shown = new Set([...messages.flatMap((m) => actionIds(m.timeline)), ...actionIds(streamingTimeline)]);
  const orphans = Object.values(cards.actions).filter((a) => !shown.has(a.id));
  const locked = generating || cards.busy;
  return (
    <div className="autonnel-puck-ai-panel__messages">
      {messages.map((msg, i) => {
        const isLast = i === messages.length - 1;
        const holdsPending = actionIds(msg.timeline).some((id) => cards.actions[id]?.status === 'pending');
        const canRetry = isLast && msg.role === 'assistant' && messages[i - 1]?.role === 'user' && !holdsPending;
        const textInTimeline = msg.role === 'assistant' && !msg.error && hasText(msg.timeline);
        return (
          <div
            key={i}
            className={`autonnel-puck-ai-panel__message autonnel-puck-ai-panel__message--${msg.role}${
              msg.error ? ' self-stretch rounded-[10px] border border-red-200 bg-red-50 px-3 py-2.5 text-red-800' : ''
            }`}
          >
            {msg.role === 'assistant' && msg.timeline && msg.timeline.segments.length > 0 && (
              <Timeline timeline={msg.timeline} cards={cards} />
            )}
            {msg.text && !textInTimeline && (
              msg.role === 'assistant' && !msg.error ? (
                <div className="autonnel-puck-ai-panel__markdown">
                  <ReactMarkdown>{msg.text}</ReactMarkdown>
                </div>
              ) : (
                <div style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</div>
              )
            )}
            {isLast && msg.continuable && (
              <button type="button" className={`${smallButton} mr-2`} onClick={onContinue} disabled={locked}>
                Continue
              </button>
            )}
            {canRetry && (
              <button type="button" className={smallButton} onClick={onRetry} disabled={locked}>
                {msg.error ? 'Retry' : 'Regenerate'}
              </button>
            )}
          </div>
        );
      })}
      {orphans.map((action) => (
        <div key={action.id} className="autonnel-puck-ai-panel__message autonnel-puck-ai-panel__message--assistant">
          <Card action={action} cards={cards} />
        </div>
      ))}
      {generating && streamingTimeline.segments.length > 0 && (
        <div className="autonnel-puck-ai-panel__message autonnel-puck-ai-panel__message--assistant">
          <Timeline timeline={streamingTimeline} cards={cards} />
        </div>
      )}
      {generating && streamingTimeline.segments.length === 0 && (
        <div className="autonnel-puck-ai-panel__status">
          <span className="autonnel-puck-ai-panel__spinner" />
          Thinking…
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}
