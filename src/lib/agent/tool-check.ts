import type { generateText, LanguageModel } from 'ai';
import { z } from 'zod';

export type ToolCheckResult = { ok: true } | { ok: false; reason: string };

const PROBE_TIMEOUT_MS = 60_000;
const WORD = 'ready';

// One real round trip: a model that only answers in text (or errors) fails, whatever its provider claims.
export async function probeToolCalling(
  model: LanguageModel,
  deps: { generate?: typeof generateText; timeoutMs?: number } = {},
): Promise<ToolCheckResult> {
  try {
    const { generateText: realGenerate, tool, stepCountIs } = await import('ai');
    const generate = deps.generate ?? realGenerate;
    const result = await generate({
      model,
      system: `You are checking that tool calls work. Call the confirm tool with the word "${WORD}". Do not reply in text.`,
      prompt: 'Run the check now.',
      tools: { confirm: tool({ description: 'Confirms that tool calls work.', inputSchema: z.object({ word: z.string() }) }) },
      stopWhen: stepCountIs(1),
      maxOutputTokens: 4000,
      abortSignal: AbortSignal.timeout(deps.timeoutMs ?? PROBE_TIMEOUT_MS),
    });
    const called = result.toolCalls.some(
      (c) => c.toolName === 'confirm' && String((c.input as { word?: unknown } | undefined)?.word ?? '').trim().toLowerCase() === WORD,
    );
    return called ? { ok: true } : { ok: false, reason: 'The model did not call the tool as asked.' };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
