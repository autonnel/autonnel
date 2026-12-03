import { defineRoute, ApiError } from '@/lib/api/define-route';
import { listLlmModels } from '@/lib/config/llm-models';
import { getAgentModelName, getAgentToolChecks, getSiteTimezone, recordAgentToolCheck, setAgentModelName } from '@/lib/config/keys';
import { getAgentBudget } from '@/lib/agent/budget';
import { resolveRenderBackend } from '@/lib/agent/probe/render-backend';
import { resolveAgentModel, supportsToolCalling } from '@/lib/agent/model';
import { probeToolCalling } from '@/lib/agent/tool-check';
import { modelSignature } from '@/lib/ai/provider';
import { makeAgentRepository } from '@/lib/agent/repository';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import type { AgentSettingsWire } from '@/contracts/settings';

async function loadTextModels(): Promise<AgentSettingsWire['textModels']> {
  const [rows, checks] = await Promise.all([listLlmModels(), getAgentToolChecks()]);
  return rows
    .filter((r) => r.type === 'text')
    .map((r) => {
      const check = checks[modelSignature(r)];
      return { name: r.name, provider: r.provider, toolCheck: check ? (check.ok ? ('passed' as const) : ('failed' as const)) : null };
    });
}

function dayIn(timeZone: string, date: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

async function loadWire(): Promise<AgentSettingsWire> {
  const [model, textModels, tz, renderBackend] = await Promise.all([
    getAgentModelName(),
    loadTextModels(),
    getSiteTimezone(),
    resolveRenderBackend().then((b) => b?.kind ?? null),
  ]);
  const today = dayIn(tz, new Date());
  const repo = makeAgentRepository();
  const [todayUsage, monthUsage] = await Promise.all([
    repo.usageSummary({ from: today, to: today }),
    repo.usageSummary({ from: `${today.slice(0, 8)}01`, to: today }),
  ]);
  let effective: AgentSettingsWire['effective'] = null;
  try {
    const r = await resolveAgentModel();
    effective = { name: r.name, source: r.source, protocol: r.protocol, toolCalling: supportsToolCalling(r) };
  } catch (error) {
    if (!(error instanceof LlmNotConfiguredError)) throw error;
  }
  let allowance: AgentSettingsWire['allowance'] = null;
  if (effective?.source === 'platform') {
    const { dailyTokens } = await getAgentBudget();
    if (dailyTokens !== null) allowance = { dailyTokens, usedToday: await repo.platformTokensOn(today) };
  }
  return { model, effective, textModels, usage: { today: todayUsage, month: monthUsage }, allowance, renderBackend };
}

// The assistant only works with a model that calls tools, so a choice is tested before it is saved.
async function testToolCalling(model: string | null): Promise<void> {
  let target: Awaited<ReturnType<typeof resolveAgentModel>>;
  try {
    target = await resolveAgentModel({ tenant: model });
  } catch (error) {
    if (error instanceof LlmNotConfiguredError) return;
    throw error;
  }
  const result = await probeToolCalling(target.model);
  const reason = result.ok ? '' : result.reason.length > 300 ? `${result.reason.slice(0, 300)}...` : result.reason;
  if (target.signature) {
    await recordAgentToolCheck(target.signature, {
      ok: result.ok,
      checkedAt: new Date().toISOString(),
      ...(result.ok ? {} : { reason }),
    });
  }
  if (!result.ok) {
    throw new ApiError(400, `${target.name} failed the tool check: ${reason} Choose a model that supports tool calling.`);
  }
}

export const GET = defineRoute('GET /api/settings/agent', { feature: 'SETTINGS_AGENT' }, async () => loadWire());

export const PUT = defineRoute('PUT /api/settings/agent', { feature: 'SETTINGS_AGENT' }, async ({ input }) => {
  const model = input?.model;
  if (model !== null && typeof model !== 'string') throw new ApiError(400, 'model must be a string or null');
  if (model !== null) {
    const known = (await loadTextModels()).some((m) => m.name === model);
    if (!known) throw new ApiError(400, `Unknown text model "${model}"`);
  }
  await testToolCalling(model);
  await setAgentModelName(model);
  return loadWire();
});
