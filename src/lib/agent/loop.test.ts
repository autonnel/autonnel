import { describe, it, expect } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import type { AgentActionView } from './types';
import { AUTO_APPLY_LIMIT_ERROR, capToolResult, MAX_AUTO_APPLIED, MAX_TOOL_BYTES, runAgentLoop, ToolAccessError, type AgentLoopEvent, type AgentLoopOptions, type AgentTool } from './loop';

const MAX_STEPS = 12;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function streamOf(parts: unknown[]) {
  return {
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    }),
  };
}

const toolCallStep = (id: string) => streamOf([
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName: 'probe', input: '{}' },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
]);

const textStep = (text: string) => streamOf([
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
]);

const probe = (run: AgentTool['run']): AgentTool => ({
  name: 'probe',
  description: 'test tool',
  inputSchema: z.object({}),
  run,
});

describe('agent loop', () => {
  it('loop stops at max steps and forces a final answer', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => toolCallStep(`c${++calls}`),
      doGenerate: async (options) => ({
        content: [{ type: 'text', text: options.tools?.length ? 'unexpected tools' : 'Final answer from what was fetched.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }),
    });
    const events: AgentLoopEvent[] = [];
    let runs = 0;
    const result = await runAgentLoop({
      model,
      system: 'system',
      messages: [{ role: 'user', content: 'Why?' }],
      tools: [probe(async () => ({ runs: ++runs }))],
          onEvent: (event) => events.push(event),
    });

    expect(model.doStreamCalls).toHaveLength(MAX_STEPS);
    expect(runs).toBe(MAX_STEPS);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(model.doGenerateCalls[0].tools ?? []).toHaveLength(0);
    expect(result).toMatchObject({ answer: 'Final answer from what was fetched.', steps: MAX_STEPS, truncated: true });
    expect(events.filter((e) => e.type === 'tool-result')).toHaveLength(MAX_STEPS);
    expect(events.at(-1)).toEqual({ type: 'text-delta', delta: 'Final answer from what was fetched.' });
  });

  it('forced final answer accepts tool results that are not plain JSON', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => toolCallStep(`c${++calls}`),
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Done.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }),
    });
    const result = await runAgentLoop({
      model,
      system: 'system',
      messages: [{ role: 'user', content: 'Why?' }],
      tools: [probe(async () => ({ note: undefined, at: new Date('2026-12-09T00:00:00Z'), items: [{ x: 1, y: undefined }] }))],
      onEvent: () => {},
    });

    expect(result).toMatchObject({ answer: 'Done.', truncated: true });
  });

  it('streams text and returns tool errors as data', async () => {
    const steps = [toolCallStep('c1'), textStep('The page is fine.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    const events: AgentLoopEvent[] = [];
    const result = await runAgentLoop({
      model,
      system: 'system',
      messages: [{ role: 'user', content: 'Why?' }],
      tools: [probe(async () => { throw new ToolAccessError(); })],
          onEvent: (event) => events.push(event),
    });

    expect(result).toMatchObject({ answer: 'The page is fine.', steps: 2, truncated: false });
    expect(events.find((e) => e.type === 'tool-error')).toMatchObject({ toolName: 'probe', error: 'Not found, or outside what you can see' });
    expect(events.at(-1)).toEqual({ type: 'text-delta', delta: 'The page is fine.' });
    const toolMessage = JSON.stringify(model.doStreamCalls[1].prompt);
    expect(toolMessage).toContain('Not found, or outside what you can see');
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('tool result over 8KB truncated', () => {
    const small = { rows: [1, 2, 3] };
    expect(capToolResult(small)).toEqual(small);

    const big = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, text: 'é'.repeat(5) })) };
    const capped = capToolResult(big) as { truncated: boolean; data: string; note: string };
    expect(capped.truncated).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(capped)).length).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    expect(capped.data.startsWith('{"rows":[{"i":0')).toBe(true);
  });

  it('runs every tool call through runScoped', async () => {
    const steps = [toolCallStep('c1'), toolCallStep('c2'), textStep('Done.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    let inScope = false;
    const seen: boolean[] = [];
    let scoped = 0;
    const runScoped = async <T>(fn: () => Promise<T>): Promise<T> => {
      scoped += 1;
      inScope = true;
      try {
        return await fn();
      } finally {
        inScope = false;
      }
    };
    await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }], onEvent: () => {},
      tools: [probe(async () => { seen.push(inScope); return { ok: true }; })],
      runScoped,
    });
    expect(seen).toEqual([true, true]);
    expect(scoped).toBe(2);
  });

  it('runs tool calls issued in one step one at a time', async () => {
    const twoCalls = streamOf([
      { type: 'stream-start', warnings: [] },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'probe', input: '{}' },
      { type: 'tool-call', toolCallId: 'c2', toolName: 'probe', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
    ]);
    const steps = [twoCalls, textStep('Done.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    let active = 0;
    let peak = 0;
    let runs = 0;
    await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }], onEvent: () => {},
      tools: [probe(async () => {
        runs += 1;
        if (runs === 1) throw new Error('first fails');
        return { ok: true };
      })],
      runScoped: async (fn) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          await new Promise((r) => setTimeout(r, 20));
          return await fn();
        } finally {
          active -= 1;
        }
      },
    });
    expect(runs).toBe(2);
    expect(peak).toBe(1);
  });

  it('hides unexpected tool errors from the model and logs them', async () => {
    const steps = [toolCallStep('c1'), textStep('Could not check.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    const events: AgentLoopEvent[] = [];
    const logged: unknown[] = [];
    await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }],
      tools: [probe(async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); })],
      onEvent: (e) => events.push(e),
      onToolError: (tool, error) => logged.push([tool, (error as Error).message]),
    });
    expect(events.find((e) => e.type === 'tool-error')).toMatchObject({ error: 'Tool failed' });
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).not.toContain('ECONNREFUSED');
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('Tool failed');
    expect(logged).toEqual([['probe', 'connect ECONNREFUSED 10.0.0.5:5432']]);
  });

  it('on timeout returns the partial answer as truncated', async () => {
    const model = new MockLanguageModelV3({
      doStream: async (options) => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 't' });
            controller.enqueue({ type: 'text-delta', id: 't', delta: 'Partial answer [row.roas]' });
            options.abortSignal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
          },
        }),
      }),
    });
    const events: AgentLoopEvent[] = [];
    const result = await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }], tools: [],
      onEvent: (e) => events.push(e), budgetMs: 50,
    });
    expect(result).toMatchObject({ answer: 'Partial answer [row.roas]', truncated: true, timedOut: true });
    expect(events.filter((e) => e.type === 'text-delta')).toEqual([{ type: 'text-delta', delta: 'Partial answer [row.roas]' }]);
  });

  it('stops calling tools at the soft budget and answers from what was fetched', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => toolCallStep(`c${++calls}`),
      doGenerate: async (options) => ({
        content: [{ type: 'text', text: options.tools?.length ? 'unexpected tools' : 'So far: two probes.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }),
    });
    const result = await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }],
      tools: [probe(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true };
      })],
      onEvent: () => undefined, budgetMs: 5_000, softBudgetMs: 40,
    });
    expect(model.doStreamCalls.length).toBeLessThan(MAX_STEPS);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result).toMatchObject({ answer: 'So far: two probes.', truncated: true, timedOut: true });
  });

  it('emits tool-call then tool-result with summary', async () => {
    const steps = [toolCallStep('c1'), textStep('Done.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    const events: AgentLoopEvent[] = [];
    const result = await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }], onEvent: (e) => events.push(e),
      tools: [probe(async () => ({ rows: [1, 2] }))],
    });
    const tools = events.filter((e) => e.type === 'tool-call' || e.type === 'tool-result');
    expect(tools[0]).toEqual({ type: 'tool-call', toolName: 'probe', input: {} });
    expect(tools[1]).toMatchObject({ type: 'tool-result', toolName: 'probe', summary: 'rows=2' });
    expect(typeof (tools[1] as { ms: number }).ms).toBe('number');
    expect(events.filter((e) => e.type === 'step-start')).toEqual([{ type: 'step-start', step: 1 }, { type: 'step-start', step: 2 }]);
    expect(result.trace).toEqual([{ toolName: 'probe', ok: true, summary: 'rows=2', ms: expect.any(Number) }]);
  });

  it('returns token usage', async () => {
    const steps = [toolCallStep('c1'), textStep('Done.')];
    const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
    const result = await runAgentLoop({
      model, system: 's', messages: [{ role: 'user', content: 'Why?' }], onEvent: () => {},
      tools: [probe(async () => ({ ok: true }))],
    });
    expect(result.usage).toEqual({ tokensIn: 2, tokensOut: 2 });
  });

  describe('proposed writes', () => {
    const view = (id: string): AgentActionView => ({
      id, tool: 'change', title: 'Change', args: { x: 1 }, preview: null, destructive: false,
      status: 'pending', error: null, expiresAt: '2026-12-02T00:00:00.000Z',
    });
    const writeTool = (run: AgentTool['run']): AgentTool => ({
      name: 'change', description: 'write tool', inputSchema: z.object({ x: z.number() }), run, kind: 'write',
    });
    const writeCallStep = (...ids: string[]) => streamOf([
      { type: 'stream-start', warnings: [] },
      ...ids.map((id) => ({ type: 'tool-call', toolCallId: id, toolName: 'change', input: '{"x":1}' })),
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
    ]);
    const noGenerate = () => async () => { throw new Error('final pass must not run'); };

    it('proposes instead of running, stops the loop and skips the final pass', async () => {
      const model = new MockLanguageModelV3({ doStream: async () => writeCallStep('w1'), doGenerate: noGenerate() });
      const events: AgentLoopEvent[] = [];
      const proposed: unknown[] = [];
      let ran = 0;
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => { ran += 1; return {}; })],
        onEvent: (e) => events.push(e),
        proposeWrite: async (_tool, args) => { proposed.push(args); return { action: view('a1') }; },
      });
      expect(proposed).toEqual([{ x: 1 }]);
      expect(ran).toBe(0);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(events).toContainEqual({ type: 'confirm', action: view('a1') });
      expect(result.pendingActionId).toBe('a1');
      expect(result.truncated).toBe(false);
      expect(result.trace).toMatchObject([{ toolName: 'change', ok: true, summary: 'awaiting confirmation', actionId: 'a1' }]);
    });

    it('allows one proposal per turn', async () => {
      const model = new MockLanguageModelV3({ doStream: async () => writeCallStep('w1', 'w2'), doGenerate: noGenerate() });
      let proposals = 0;
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: () => undefined,
        proposeWrite: async () => { proposals += 1; return { action: view(`a${proposals}`) }; },
      });
      expect(proposals).toBe(1);
      expect(result.pendingActionId).toBe('a1');
      expect(result.trace.map((t) => t.ok)).toEqual([true, false]);
      expect(result.trace[1].summary).toBe('Only one change can be proposed at a time. Wait for the user to run or cancel the first one.');
    });

    it('returns a refused proposal to the model and keeps going', async () => {
      const steps = [writeCallStep('w1'), textStep('Could not propose.')];
      const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
      const events: AgentLoopEvent[] = [];
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: (e) => events.push(e),
        proposeWrite: async () => ({ error: 'Too large' }),
      });
      expect(model.doStreamCalls).toHaveLength(2);
      expect(events.some((e) => e.type === 'confirm')).toBe(false);
      expect(result.pendingActionId).toBeUndefined();
      expect(result.answer).toBe('Could not propose.');
      expect(result.trace[0]).toMatchObject({ ok: false, summary: 'Too large' });
    });

    it('a refused proposal does not use up the turn', async () => {
      const steps = [writeCallStep('w1'), writeCallStep('w2')];
      const model = new MockLanguageModelV3({ doStream: async () => steps.shift()!, doGenerate: noGenerate() });
      let calls = 0;
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: () => undefined,
        proposeWrite: async () => (++calls === 1 ? { error: 'Too large' } : { action: view('a2') }),
      });
      expect(result.pendingActionId).toBe('a2');
    });

    it('allows one proposal per turn when proposeWrite is slow', async () => {
      const model = new MockLanguageModelV3({ doStream: async () => writeCallStep('w1', 'w2'), doGenerate: noGenerate() });
      let proposals = 0;
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: () => undefined,
        proposeWrite: async () => {
          const n = ++proposals;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { action: view(`a${n}`) };
        },
      });
      expect(proposals).toBe(1);
      expect(result.pendingActionId).toBe('a1');
    });

    it('keeps the pending action id when the budget runs out after a proposal', async () => {
      const model = new MockLanguageModelV3({
        doStream: async (options) => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({ type: 'tool-call', toolCallId: 'w1', toolName: 'change', input: '{"x":1}' });
              options.abortSignal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
            },
          }),
        }),
      });
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: () => undefined, budgetMs: 80,
        proposeWrite: async () => ({ action: view('a1') }),
      });
      expect(result).toMatchObject({ timedOut: true, pendingActionId: 'a1' });
    });

    it('refuses writes without proposeWrite', async () => {
      const steps = [writeCallStep('w1'), textStep('Cannot change.')];
      const model = new MockLanguageModelV3({ doStream: async () => steps.shift()! });
      let ran = 0;
      const result = await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => { ran += 1; return {}; })],
        onEvent: () => undefined,
      });
      expect(ran).toBe(0);
      expect(result.trace[0]).toMatchObject({ ok: false, summary: 'Changes are not available here' });
    });

    it('runs the proposal through runScoped', async () => {
      const model = new MockLanguageModelV3({ doStream: async () => writeCallStep('w1'), doGenerate: noGenerate() });
      let scoped = 0;
      await runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [writeTool(async () => ({}))],
        onEvent: () => undefined,
        runScoped: (fn) => { scoped += 1; return fn(); },
        proposeWrite: async () => ({ action: view('a1') }),
      });
      expect(scoped).toBe(1);
    });
  });
  describe('auto-applied writes', () => {
    const view = (id: string, over: Partial<AgentActionView> = {}): AgentActionView => ({
      id, tool: 'change', title: 'Change', args: { x: 1 }, preview: null, destructive: false,
      status: 'done', error: null, expiresAt: '2026-12-02T00:00:00.000Z', autoApplied: true, ...over,
    });
    const autoTool = (autoApply: AgentTool['autoApply']): AgentTool => ({
      name: 'change', description: 'write tool', inputSchema: z.object({ x: z.number() }), run: async () => ({}), kind: 'write', autoApply,
    });
    const callStep = (...ids: string[]) => streamOf([
      { type: 'stream-start', warnings: [] },
      ...ids.map((id) => ({ type: 'tool-call', toolCallId: id, toolName: 'change', input: '{"x":1}' })),
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
    ]);

    function run(steps: ReturnType<typeof streamOf>[], options: Partial<AgentLoopOptions>) {
      const model = new MockLanguageModelV3({ doStream: async () => steps.shift() ?? textStep('Changed it.') });
      const events: AgentLoopEvent[] = [];
      const done = runAgentLoop({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools: [autoTool(async () => true)],
        onEvent: (e) => events.push(e),
        ...options,
      });
      return { done, events, model };
    }

    it('applies directly, emits applied, keeps going and returns the result to the model', async () => {
      let applied = 0;
      let proposed = 0;
      const { done, events, model } = run([callStep('w1')], {
        applyWrite: async () => { applied += 1; return { action: view('a1'), outcome: { ok: true, result: { id: 'w1' } } }; },
        proposeWrite: async () => { proposed += 1; return { action: view('p1', { status: 'pending' }) }; },
      });
      const result = await done;
      expect(applied).toBe(1);
      expect(proposed).toBe(0);
      expect(events).toContainEqual({ type: 'applied', action: view('a1') });
      expect(result.pendingActionId).toBeUndefined();
      expect(result.answer).toBe('Changed it.');
      expect(result.trace[0]).toMatchObject({ toolName: 'change', ok: true, summary: 'applied', actionId: 'a1' });
      const toolMessage = JSON.stringify(model.doStreamCalls[1].prompt);
      expect(toolMessage).toContain('applied');
      expect(toolMessage).toContain('w1');
    });

    it('tells the model a write filed as a suggestion was not applied', async () => {
      const { done, events, model } = run([callStep('w1')], {
        applyWrite: async () => ({ action: view('a1', { suggested: true }), outcome: { ok: true, result: { status: 'suggested', note: 'Waiting for approval.' } } }),
      });
      const result = await done;
      expect(events).toContainEqual({ type: 'applied', action: view('a1', { suggested: true }) });
      expect(result.trace[0]).toMatchObject({ summary: 'suggested' });
      const toolMessage = JSON.stringify(model.doStreamCalls[1].prompt);
      expect(toolMessage).toContain('Waiting for approval.');
      expect(toolMessage).not.toContain('\\"status\\":\\"applied\\"');
    });

    it('proposes when the tool declines auto-apply, and when it has no applier', async () => {
      let proposed = 0;
      const declined = run([callStep('w1')], {
        tools: [autoTool(async () => false)],
        applyWrite: async () => { throw new Error('must not apply'); },
        proposeWrite: async () => { proposed += 1; return { action: view('p1', { status: 'pending' }) }; },
      });
      expect((await declined.done).pendingActionId).toBe('p1');
      const noApplier = run([callStep('w1')], {
        proposeWrite: async () => { proposed += 1; return { action: view('p2', { status: 'pending' }) }; },
      });
      expect((await noApplier.done).pendingActionId).toBe('p2');
      expect(proposed).toBe(2);
    });

    it('a failing auto-apply check proposes instead', async () => {
      const { done } = run([callStep('w1')], {
        tools: [autoTool(async () => { throw new ToolAccessError('Watch not found.'); })],
        applyWrite: async () => { throw new Error('must not apply'); },
        proposeWrite: async () => ({ action: view('p1', { status: 'pending' }) }),
      });
      expect((await done).pendingActionId).toBe('p1');
    });

    it(`allows ${MAX_AUTO_APPLIED} per turn, then returns an error to the model`, async () => {
      let applied = 0;
      const ids = Array.from({ length: MAX_AUTO_APPLIED + 1 }, (_, i) => `w${i}`);
      const { done } = run([callStep(...ids)], {
        applyWrite: async () => { applied += 1; return { action: view(`a${applied}`), outcome: { ok: true, result: {} } }; },
      });
      const result = await done;
      expect(applied).toBe(MAX_AUTO_APPLIED);
      expect(result.trace.filter((t) => t.ok)).toHaveLength(MAX_AUTO_APPLIED);
      expect(result.trace.find((t) => !t.ok)?.summary).toBe(AUTO_APPLY_LIMIT_ERROR);
    });

    it('does not block a following proposal in the same turn', async () => {
      const steps = [callStep('w1'), callStep('w2')];
      let checks = 0;
      const { done, events } = run(steps, {
        tools: [autoTool(async () => ++checks === 1)],
        applyWrite: async () => ({ action: view('a1'), outcome: { ok: true, result: {} } }),
        proposeWrite: async () => ({ action: view('p1', { status: 'pending' }) }),
      });
      const result = await done;
      expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['applied', 'confirm']));
      expect(result.pendingActionId).toBe('p1');
    });

    it('a failed apply is reported to the model and still shown', async () => {
      const failed = view('a1', { status: 'failed', error: 'Watch not found.' });
      const { done, events } = run([callStep('w1')], {
        applyWrite: async () => ({ action: failed, outcome: { ok: false, error: 'Watch not found.' } }),
      });
      const result = await done;
      expect(events).toContainEqual({ type: 'applied', action: failed });
      expect(result.trace[0]).toMatchObject({ ok: false, summary: 'Watch not found.', actionId: 'a1' });
    });

    it('a refused apply (nothing stored) returns its error and frees the slot', async () => {
      let calls = 0;
      const ids = Array.from({ length: MAX_AUTO_APPLIED + 1 }, (_, i) => `w${i}`);
      const { done, events } = run([callStep(...ids)], {
        applyWrite: async () => (++calls === 1 ? { error: 'Too large' } : { action: view(`a${calls}`), outcome: { ok: true, result: {} } }),
      });
      const result = await done;
      expect(result.trace[0]).toMatchObject({ ok: false, summary: 'Too large' });
      expect(result.trace.slice(1).every((t) => t.ok)).toBe(true);
      expect(events.filter((e) => e.type === 'applied')).toHaveLength(MAX_AUTO_APPLIED);
    });
  });
});
