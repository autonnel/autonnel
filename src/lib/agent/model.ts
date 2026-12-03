import { resolveLlmModel, type ResolvedModel } from '@/lib/ai/provider';
import { getAgentModelName, getAgentToolChecks } from '@/lib/config/keys';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import { getPolicyHooks } from '@/lib/plugins/registry';
import { getCurrentTenantId } from '@/lib/tenant/context';

export type AgentModelSource = 'tenant' | 'platform' | 'default';

// override.tenant stands in for the saved setting, so a choice can be tested before it is saved.
export async function resolveAgentModel(override?: { tenant: string | null }): Promise<ResolvedModel & { source: AgentModelSource; name: string; toolCalling?: boolean }> {
  const candidates: Array<{ source: AgentModelSource; name: string | undefined }> = [
    { source: 'tenant', name: (override ? override.tenant : await getAgentModelName()) || undefined },
    { source: 'platform', name: (await getPolicyHooks().agentModel({ id: getCurrentTenantId() })) || undefined },
    { source: 'default', name: undefined },
  ];
  for (const { source, name } of candidates) {
    if (source !== 'default' && !name) continue;
    try {
      const resolved = await resolveLlmModel(name);
      const check = resolved.signature ? (await getAgentToolChecks())[resolved.signature] : undefined;
      return { ...resolved, source, name: name ?? resolved.modelId, ...(check ? { toolCalling: check.ok } : {}) };
    } catch (error) {
      if (!(error instanceof LlmNotConfiguredError)) throw error;
    }
  }
  throw new LlmNotConfiguredError();
}

// A recorded tool check (Settings → Agent) decides; without one, only Workers AI is presumed unable.
export function supportsToolCalling(model: { protocol: ResolvedModel['protocol']; toolCalling?: boolean }): boolean {
  return model.toolCalling ?? model.protocol !== 'workers-ai';
}
