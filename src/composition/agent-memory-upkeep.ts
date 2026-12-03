import { z } from 'zod';
import { getCache } from '@/lib/adapters/cache';
import { createLogger } from '@/lib/logger';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import { REWRITE_INSTRUCTION, runDailyCompaction, runMemoryCompaction } from '@/lib/agent/memory/compact';
import type { NoteScope } from '@/lib/agent/memory/notes';
import { firstJsonObject } from '@/lib/agent/watches/llm-judge';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { checkTokenBudget } from '@/lib/agent/budget';
import { loadAgentMemory } from '@/lib/agent/memory/context';
import { runMemoryExtraction, runMemoryExtractionSweep, type ExtractionSweepDeps } from '@/lib/agent/memory/extract';
import { memoryAgentTools } from '@/lib/agent/memory/tools';
import { makeMemoryRepository } from '@/lib/agent/memory/repository';
import { makeNoteRepository, type NoteViewer } from '@/lib/agent/memory/notes';
import { makeNoteViewer } from '@/lib/agent/memory/viewer';
import { listGuides } from '@/lib/agent/guides';
import { makeMemorySuggestions } from '@/lib/agent/memory/suggestions';
import { resolveAgentModel } from '@/lib/agent/model';
import { makeAgentRepository } from '@/lib/agent/repository';
import { siteDay } from '@/lib/agent/watches/default-llm';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';

// Conversations last touched longer ago than this are not reviewed (also keeps the first run off old history).
export const EXTRACTION_LOOKBACK_MS = 3 * 24 * 60 * 60_000;
const EXTRACTION_TIMEOUT_MS = 30_000;

export function makeMemoryExtractionDeps(options: {
  deadline: number;
  principalFor: (userId: string) => Promise<Principal | null>;
}): ExtractionSweepDeps {
  const agent = makeAgentRepository();
  let model: Awaited<ReturnType<typeof resolveAgentModel>> | null = null;
  return {
    now: () => new Date(),
    deadline: options.deadline,
    siteDay,
    runsOn: (day) => agent.memoryRunsOn(day),
    async admit(day) {
      try {
        model = await resolveAgentModel();
      } catch (error) {
        if (error instanceof LlmNotConfiguredError) return 'no-model';
        throw error;
      }
      const budget = await checkTokenBudget({ source: model.source, day, usedPlatformTokens: () => agent.platformTokensOn(day) });
      return budget.ok ? 'ok' : 'over-budget';
    },
    quiet: (before, limit) => agent.quietConversations({ before, since: new Date(before.getTime() - EXTRACTION_LOOKBACK_MS), limit }),
    markPass: (conversation, at) => agent.markMemoryPass(conversation.id, at, conversation.updatedAt),
    async extract(conversation, input) {
      const principal = await options.principalFor(conversation.userId);
      if (!principal || !principal.permissions.has(toFeatureKey('AGENT')) || !model) return null;
      const visible = await resolveVisibleFunnels({ id: principal.userId });
      const loaded = await loadAgentMemory({ principal, visible });
      const memory = { store: loaded.store ?? '', personal: loaded.personal ?? '', index: loaded.index ?? '' };
      let viewer: NoteViewer | undefined;
      const tools = memoryAgentTools({
        principal,
        visible,
        repository: makeMemoryRepository,
        notes: makeNoteRepository,
        suggestions: makeMemorySuggestions,
        viewer: () => (viewer ??= makeNoteViewer(principal, visible)),
        guides: listGuides,
        conversationId: () => conversation.id,
      });
      const resolved = model;
      const { generateText } = await import('ai');
      return runMemoryExtraction(input, {
        memory,
        tools,
        async generate({ system, prompt }) {
          const result = await generateText({ model: resolved.model, system, prompt, maxRetries: 1, abortSignal: AbortSignal.timeout(EXTRACTION_TIMEOUT_MS) });
          return { text: result.text, tokensIn: result.totalUsage?.inputTokens ?? 0, tokensOut: result.totalUsage?.outputTokens ?? 0 };
        },
      });
    },
    recordRun: (day, usage) => agent.recordUsage({ day, source: model?.source ?? 'tenant', ...usage, kind: 'memory' }),
  };
}

const log = createLogger('agent:memory-upkeep');
const COMPACT_DAY_TTL_SECONDS = 26 * 60 * 60;
const MERGE_SYSTEM =
  'Merge these notes about the same topic into one note. Keep every distinct fact and instruction; merge repeats; do not add anything. ' +
  'Reply with one JSON object and nothing else: {"title": "at most 80 characters", "summary": "one line, at most 160 characters", "body": "markdown"}.';
const mergedSchema = z.object({ title: z.string().min(1).max(80), summary: z.string().max(160), body: z.string().min(1) });

// Ids the audit log records as deleted: a note naming one points at something that is gone.
async function deletedIds(ids: string[]): Promise<Set<string>> {
  const db = getTenantPrisma() as any;
  const rows: Array<{ entityId: string | null }> = await db.auditLog.findMany({
    where: { entityId: { in: ids }, action: { endsWith: '.deleted' } },
    select: { entityId: true },
  });
  return new Set(rows.map((r) => r.entityId).filter((id): id is string => !!id));
}

const SCOPE_MODEL: Record<Exclude<NoteScope['type'], 'store'>, string> = { funnel: 'funnel', page: 'page', goal: 'agentGoal', watch: 'agentWatch' };

async function targetExists(scope: NoteScope): Promise<boolean> {
  if (scope.type === 'store') return true;
  const db = getTenantPrisma() as any;
  return (await db[SCOPE_MODEL[scope.type]].findFirst({ where: { id: scope.id }, select: { id: true } })) !== null;
}

async function claimCompactionDay(day: string): Promise<boolean> {
  try {
    return await getCache().acquireLock(`agent:memory-compact:${getCurrentTenantId()}:${day}`, COMPACT_DAY_TTL_SECONDS);
  } catch (error) {
    log.warn('memory compaction day not claimed', { error });
    return false;
  }
}

// The note upkeep always runs; the model steps (core rewrite, note merge) only with a model and allowance left.
export async function compactMemoryOnce(day: string, deadline: number): Promise<boolean> {
  let model: Awaited<ReturnType<typeof resolveAgentModel>> | null = null;
  try {
    model = await resolveAgentModel();
  } catch (error) {
    if (!(error instanceof LlmNotConfiguredError)) throw error;
  }
  const agent = makeAgentRepository();
  if (model && !(await checkTokenBudget({ source: model.source, day, usedPlatformTokens: () => agent.platformTokensOn(day) })).ok) model = null;
  const usage = { tokensIn: 0, tokensOut: 0, calls: 0 };
  const ask = async (system: string, prompt: string) => {
    const { generateText } = await import('ai');
    usage.calls++;
    const result = await generateText({ model: model!.model, system, prompt, maxRetries: 1, abortSignal: AbortSignal.timeout(EXTRACTION_TIMEOUT_MS) });
    usage.tokensIn += result.totalUsage?.inputTokens ?? 0;
    usage.tokensOut += result.totalUsage?.outputTokens ?? 0;
    return result.text;
  };
  const ran = await runDailyCompaction({
    day,
    claimDay: claimCompactionDay,
    compact: () =>
      runMemoryCompaction({
        db: getTenantPrisma(),
        now: new Date(),
        deadline,
        rewrite: model
          ? (text, limit) => ask(`${REWRITE_INSTRUCTION} The result must stay under ${limit} characters. Reply with the new text only.`, text)
          : null,
        merge: model
          ? async (notes) => {
              const text = await ask(MERGE_SYSTEM, notes.map((n) => `## ${n.title}\n${n.summary}\n\n${n.body}`).join('\n\n---\n\n'));
              const parsed = mergedSchema.safeParse(firstJsonObject(text));
              return parsed.success ? parsed.data : null;
            }
          : null,
        targetExists,
        deletedIds,
      }),
  });
  if (model && usage.calls > 0) await agent.recordUsage({ day, source: model.source, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, kind: 'memory' });
  return ran;
}

// Extraction first (people are waiting on it), then the daily compaction if the tick has time left.
export async function runMemoryUpkeep(deadline: number, principalFor: (userId: string) => Promise<Principal | null>) {
  const swept = await runMemoryExtractionSweep(makeMemoryExtractionDeps({ deadline, principalFor }));
  if (Date.now() < deadline) {
    try {
      await compactMemoryOnce(await siteDay(), deadline);
    } catch (error) {
      log.warn('memory compaction failed', { error });
    }
  }
  return swept;
}
