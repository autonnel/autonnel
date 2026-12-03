import { describe, expect, it, vi } from 'vitest';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import type { AgentLoopOptions, AgentLoopResult, AgentTool } from '../loop';
import {
  DATA_PREFACE,
  EXPLAIN_MAX_CHARS,
  INVESTIGATION_UNFINISHED,
  NO_MODEL_ERROR,
  REASON_MAX_CHARS,
  makeWatchLlm,
  parseVerdict,
} from './llm-judge';

describe('parseVerdict', () => {
  it('reads a bare verdict', () => {
    expect(parseVerdict('{"alert": true, "reason": "Paid fell to 0"}')).toEqual({ alert: true, reason: 'Paid fell to 0' });
    expect(parseVerdict('{"alert": false, "reason": "Normal"}')).toEqual({ alert: false, reason: 'Normal' });
  });

  it('takes the first JSON object out of surrounding prose', () => {
    const text = 'Looking at the data, {"alert": true, "reason": "Spike {in} errors"} and later {"alert": false}';
    expect(parseVerdict(text)).toEqual({ alert: true, reason: 'Spike {in} errors' });
    expect(parseVerdict('```json\n{"alert": false, "reason": "ok"}\n```')).toEqual({ alert: false, reason: 'ok' });
  });

  it('never alerts on a non-boolean alert', () => {
    expect(parseVerdict('{"alert": "yes", "reason": "looks bad"}')).toEqual({ alert: null, reason: 'looks bad' });
    expect(parseVerdict('{"alert": null, "reason": "cannot tell"}')).toEqual({ alert: null, reason: 'cannot tell' });
    expect(parseVerdict('{"alert": 1}')).toEqual({ alert: null, reason: null });
    expect(parseVerdict('{"reason": "no field"}')).toEqual({ alert: null, reason: 'no field' });
  });

  it('gives null for text without a parseable object', () => {
    expect(parseVerdict('Yes, alert.')).toEqual({ alert: null, reason: null });
    expect(parseVerdict('{"alert": true, ')).toEqual({ alert: null, reason: null });
    expect(parseVerdict('[{"alert": true}]')).toEqual({ alert: true, reason: null });
    expect(parseVerdict('')).toEqual({ alert: null, reason: null });
  });

  it('cuts the reason to 300 characters', () => {
    const r = parseVerdict(JSON.stringify({ alert: true, reason: 'x'.repeat(400) }));
    expect(r.reason).toHaveLength(REASON_MAX_CHARS);
  });
});

const readTool = (name: string, kind: AgentTool['kind'] = 'read'): AgentTool => ({
  name,
  description: '',
  inputSchema: {} as any,
  kind,
  run: vi.fn(async () => ({})),
});

const loopResult = (answer: string, over: Partial<AgentLoopResult> = {}): AgentLoopResult => ({
  answer,
  steps: 1,
  truncated: false,
  timedOut: false,
  trace: [],
  usage: { tokensIn: 40, tokensOut: 5 },
  ...over,
});

function setup(over: Record<string, any> = {}) {
  const deps = {
    resolveModel: vi.fn(async () => ({ model: {} as any, modelId: 'm', protocol: 'openai-compatible' as const, source: 'platform' as const, name: 'm' })),
    budget: vi.fn(async () => ({ ok: true })),
    recordUsage: vi.fn(async () => {}),
    siteDay: vi.fn(async () => '2026-12-02'),
    runLoop: vi.fn(async (_o: AgentLoopOptions) => loopResult('{"alert": false, "reason": "fine"}')),
    generate: vi.fn(async () => ({ text: '{"alert": true, "reason": "odd"}', totalUsage: { inputTokens: 100, outputTokens: 10 } })) as any,
    ...over,
  };
  return { deps, llm: makeWatchLlm(deps) };
}

describe('makeWatchLlm.judge', () => {
  it('tier B makes one call without tools, data wrapped as data, and records watch usage', async () => {
    const { deps, llm } = setup();
    const out = await llm.judge({ tier: 'B', question: 'Did sales look odd?', data: { m: { total: { paid: 2 } } } });
    expect(out).toEqual({ kind: 'verdict', alert: true, reason: 'odd' });
    expect(deps.generate).toHaveBeenCalledTimes(1);
    const call = deps.generate.mock.calls[0][0];
    expect(call.tools).toBeUndefined();
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    expect(call.prompt).toContain('Did sales look odd?');
    expect(call.prompt).toContain(DATA_PREFACE);
    expect(call.prompt).toContain('"paid":2');
    expect(deps.runLoop).not.toHaveBeenCalled();
    expect(deps.budget).toHaveBeenCalledWith({ source: 'platform', day: '2026-12-02' });
    expect(deps.recordUsage).toHaveBeenCalledWith({ day: '2026-12-02', source: 'platform', tokensIn: 100, tokensOut: 10, kind: 'watch' });
  });

  it('over budget does not call the model', async () => {
    const { deps, llm } = setup({ budget: vi.fn(async () => ({ ok: false })) });
    expect(await llm.judge({ tier: 'B', question: 'q', data: {} })).toEqual({ kind: 'over-budget' });
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.recordUsage).not.toHaveBeenCalled();
  });

  it('no model, or a model without tool calling for tier C, is no-model', async () => {
    const none = setup({ resolveModel: vi.fn(async () => { throw new LlmNotConfiguredError(); }) });
    expect(await none.llm.judge({ tier: 'B', question: 'q', data: {} })).toEqual({ kind: 'no-model' });
    const workers = setup({ resolveModel: vi.fn(async () => ({ model: {}, modelId: 'w', protocol: 'workers-ai', source: 'tenant', name: 'w' })) });
    expect(await workers.llm.judge({ tier: 'C', task: 't', tools: [], data: {} })).toEqual({ kind: 'no-model' });
    expect(workers.deps.runLoop).not.toHaveBeenCalled();
    expect(NO_MODEL_ERROR).toBe('No AI model is configured for the assistant.');
  });

  it('a failing call is failed with a message that hides provider details', async () => {
    const { llm } = setup({ generate: vi.fn(async () => { throw new Error('401 from https://api.secret.example key sk-123'); }) });
    const out = await llm.judge({ tier: 'B', question: 'q', data: {} });
    expect(out.kind).toBe('failed');
    expect(JSON.stringify(out)).not.toMatch(/secret|sk-123/);
  });

  it('tier C runs the loop with read tools only, bounded, and no proposeWrite', async () => {
    const { deps, llm } = setup();
    const out = await llm.judge({
      tier: 'C',
      task: 'Check the checkout page works',
      tools: [readTool('query_metric'), readTool('update_page', 'write'), { ...readTool('legacy'), kind: undefined }],
      data: { h: { ok: true } },
    });
    expect(out).toEqual({ kind: 'verdict', alert: false, reason: 'fine' });
    const options = deps.runLoop.mock.calls[0][0];
    expect(options.tools.map((t: AgentTool) => t.name)).toEqual(['query_metric']);
    expect(options.proposeWrite).toBeUndefined();
    expect(options.maxSteps).toBe(8);
    expect(options.budgetMs).toBe(45_000);
    expect(options.system).toContain('"alert"');
    expect(options.messages[0].content).toContain('Check the checkout page works');
    expect(options.messages[0].content).toContain(DATA_PREFACE);
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.recordUsage).toHaveBeenCalledWith({ day: '2026-12-02', source: 'platform', tokensIn: 40, tokensOut: 5, kind: 'watch' });
  });
});

describe('makeWatchLlm context', () => {
  it('puts the owner memory and notes index in the system and the watch notes in the first message', async () => {
    const { deps, llm } = setup();
    const context = { system: 'Notes and guides (read one with read_note):\nn1 · Watch context · why', notes: 'WATCH NOTE BODY' };
    await llm.judge({ tier: 'C', task: 't', tools: [], data: {}, context });
    expect(deps.runLoop.mock.calls[0][0].system).toContain('n1 · Watch context · why');
    expect(deps.runLoop.mock.calls[0][0].messages[0].content).toContain('Notes for this task:\nWATCH NOTE BODY');
    await llm.explain({ watchName: 'w', reading: 'r', values: {}, data: {}, tools: [], context });
    expect(deps.runLoop.mock.calls[1][0].system).toContain('n1 · Watch context');
    expect(deps.runLoop.mock.calls[1][0].messages[0].content).toContain('WATCH NOTE BODY');
  });
});

describe('makeWatchLlm.explain', () => {
  const input = { watchName: 'Paid drop', reading: 'm.total.paid < 5', values: { 'm.total.paid': 2 }, data: { m: {} }, tools: [readTool('query_metric'), readTool('delete_page', 'write')] };

  it('runs a bounded read-only pass and cuts the answer to 600 characters', async () => {
    const { deps, llm } = setup({ runLoop: vi.fn(async () => loopResult('y'.repeat(900))) });
    const text = await llm.explain(input);
    expect(text).toHaveLength(EXPLAIN_MAX_CHARS);
    const options = deps.runLoop.mock.calls[0][0];
    expect(options.maxSteps).toBe(6);
    expect(options.budgetMs).toBe(30_000);
    expect(options.tools.map((t: AgentTool) => t.name)).toEqual(['query_metric']);
    expect(options.proposeWrite).toBeUndefined();
    expect(options.messages[0].content).toContain(DATA_PREFACE);
    expect(deps.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'watch' }));
  });

  it('gives null over budget, without a model, on failure or on an empty answer', async () => {
    expect(await setup({ budget: vi.fn(async () => ({ ok: false })) }).llm.explain(input)).toBeNull();
    expect(await setup({ resolveModel: vi.fn(async () => { throw new LlmNotConfiguredError(); }) }).llm.explain(input)).toBeNull();
    expect(await setup({ runLoop: vi.fn(async () => { throw new Error('boom'); }) }).llm.explain(input)).toBeNull();
    expect(await setup({ runLoop: vi.fn(async () => loopResult('   ')) }).llm.explain(input)).toBeNull();
  });
});

describe('makeWatchLlm unfinished and failed calls', () => {
  it('a tier C loop that runs out of steps or time without a verdict is failed', async () => {
    for (const over of [{ truncated: true }, { truncated: true, timedOut: true }]) {
      const { llm } = setup({ runLoop: vi.fn(async () => loopResult('I looked at several pages and', over)) });
      const out = await llm.judge({ tier: 'C', task: 't', tools: [], data: {} });
      expect(out.kind).toBe('failed');
      if (out.kind === 'failed') expect(out.error).toBe(INVESTIGATION_UNFINISHED);
    }
  });

  it('a complete tier C answer with a null alert stays a verdict', async () => {
    const { llm } = setup({ runLoop: vi.fn(async () => loopResult('{"alert": null, "reason": "Cannot tell."}')) });
    expect(await llm.judge({ tier: 'C', task: 't', tools: [], data: {} })).toEqual({ kind: 'verdict', alert: null, reason: 'Cannot tell.' });
  });

  it('a truncated tier C answer that still has a verdict is used', async () => {
    const { llm } = setup({ runLoop: vi.fn(async () => loopResult('{"alert": true, "reason": "Broken."}', { truncated: true })) });
    expect(await llm.judge({ tier: 'C', task: 't', tools: [], data: {} })).toEqual({ kind: 'verdict', alert: true, reason: 'Broken.' });
  });

  it('records usage even when the call fails after the model was reached', async () => {
    const b = setup({ generate: vi.fn(async () => { throw new Error('boom'); }) });
    await b.llm.judge({ tier: 'B', question: 'q', data: {} });
    expect(b.deps.recordUsage).toHaveBeenCalledWith({ day: '2026-12-02', source: 'platform', tokensIn: 0, tokensOut: 0, kind: 'watch' });

    const c = setup({ runLoop: vi.fn(async () => { throw new Error('boom'); }) });
    await c.llm.judge({ tier: 'C', task: 't', tools: [], data: {} });
    expect(c.deps.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ tokensIn: 0, tokensOut: 0, kind: 'watch' }));

    const unfinished = setup({ runLoop: vi.fn(async () => loopResult('', { truncated: true, timedOut: true, usage: { tokensIn: 70, tokensOut: 3 } })) });
    await unfinished.llm.judge({ tier: 'C', task: 't', tools: [], data: {} });
    expect(unfinished.deps.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ tokensIn: 70, tokensOut: 3 }));

    const e = setup({ runLoop: vi.fn(async () => { throw new Error('boom'); }) });
    expect(await e.llm.explain({ watchName: 'w', reading: 'r', values: null, data: null, tools: [] })).toBeNull();
    expect(e.deps.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ tokensIn: 0, tokensOut: 0, kind: 'watch' }));
  });

  it('a failing usage write does not change the result', async () => {
    const { llm } = setup({ recordUsage: vi.fn(async () => { throw new Error('db down'); }) });
    expect(await llm.judge({ tier: 'B', question: 'q', data: {} })).toEqual({ kind: 'verdict', alert: true, reason: 'odd' });
  });
});
