import { describe, expect, it, vi } from 'vitest';
import { probeToolCalling } from './tool-check';

const model = {} as never;

describe('probeToolCalling', () => {
  it('passes when the model calls the confirm tool with the word', async () => {
    const generate = vi.fn(async () => ({ toolCalls: [{ toolName: 'confirm', input: { word: ' Ready ' } }], text: '' }));
    expect(await probeToolCalling(model, { generate: generate as never })).toEqual({ ok: true });
    const call = (generate.mock.calls[0] as unknown[])[0] as { tools: Record<string, unknown>; toolChoice?: unknown };
    expect(Object.keys(call.tools)).toEqual(['confirm']);
  });

  it('fails when the model answers in text', async () => {
    const generate = vi.fn(async () => ({ toolCalls: [], text: 'I cannot call tools.' }));
    const r = await probeToolCalling(model, { generate: generate as never });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toContain('did not call the tool');
  });

  it('fails when the call fails', async () => {
    const generate = vi.fn(async () => {
      throw new Error('AiError: Model has been deprecated');
    });
    const r = await probeToolCalling(model, { generate: generate as never });
    expect(r).toEqual({ ok: false, reason: 'AiError: Model has been deprecated' });
  });
});
