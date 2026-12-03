import { describe, it, expect, vi, beforeEach } from 'vitest';

const recordUsage = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../model', async (orig) => ({
  ...(await orig<typeof import('../model')>()),
  resolveAgentModel: async () => ({ model: {}, protocol: 'openai', source: 'platform', name: 'm' }),
}));
vi.mock('../repository', () => ({
  makeAgentRepository: () => ({ recordUsage, platformTokensOn: async () => 0 }),
}));
vi.mock('../loop', async (orig) => ({
  ...(await orig<typeof import('../loop')>()),
  runAgentLoop: async () => ({ answer: '{"alert": true, "reason": "x"}', usage: { tokensIn: 40, tokensOut: 5 }, truncated: false, timedOut: false }),
}));
vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async () => ({ text: '{"alert": false, "reason": "fine"}', totalUsage: { inputTokens: 12, outputTokens: 3 } }),
}));
vi.mock('@/lib/config/keys', async (orig) => ({
  ...(await orig<typeof import('@/lib/config/keys')>()),
  getSiteTimezone: async () => 'UTC',
}));
vi.mock('../budget', async (orig) => ({
  ...(await orig<typeof import('../budget')>()),
  getAgentBudget: async () => ({ dailyTokens: null, watchLimit: 50, minWatchIntervalMinutes: 5 }),
}));

import { defaultWatchLlm } from './default-llm';

beforeEach(() => recordUsage.mockClear());

describe('defaultWatchLlm', () => {
  it('records usage for scheduled B and C runs', async () => {
    const llm = defaultWatchLlm();
    expect(await llm.judge({ tier: 'B', question: 'q', data: {} })).toEqual({ kind: 'verdict', alert: false, reason: 'fine' });
    expect(await llm.judge({ tier: 'C', task: 't', tools: [], data: {} })).toEqual({ kind: 'verdict', alert: true, reason: 'x' });
    expect(recordUsage.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      expect.objectContaining({ source: 'platform', tokensIn: 12, tokensOut: 3, kind: 'watch' }),
      expect.objectContaining({ source: 'platform', tokensIn: 40, tokensOut: 5, kind: 'watch' }),
    ]);
  });
});
