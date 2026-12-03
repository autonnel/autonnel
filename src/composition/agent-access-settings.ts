import { knownAgentToolNames, pluginAgentToolInfo } from '@/lib/agent/tool-names';
import { toolGroups } from '@/composition/mcp/tools';
import { watchAgentToolInfo } from '@/lib/agent/watches/tools';
import { memoryAgentToolInfo } from '@/lib/agent/memory/tools';
import { getAgentAccess, parseAgentAccess, validateAgentAccessInput, type AgentAccessConfig } from '@/lib/agent-access/config';
import { readStoredConfig, setConfig } from '@/lib/config/get-config';
import { diffFields, recordAudit } from '@/lib/audit/record';
import { ConfigKeys } from '@/lib/config/keys';
import type { AgentAccessWire } from '@/contracts/settings';

function toolInfo() {
  return [
    ...toolGroups().flatMap((g) =>
      g.tools.map((t) => ({ group: g.label, name: t.name, title: t.title, description: t.description })),
    ),
    ...pluginAgentToolInfo(),
    ...watchAgentToolInfo(),
    ...memoryAgentToolInfo(),
  ];
}

export async function loadAgentAccessWire(): Promise<AgentAccessWire> {
  const tools = toolInfo();
  const access = await getAgentAccess(knownAgentToolNames());
  return { ...access, tools };
}

export async function saveAgentAccess(input: unknown): Promise<AgentAccessWire> {
  const tools = toolInfo();
  const known = knownAgentToolNames();
  const access = validateAgentAccessInput(input, known);
  const before = parseAgentAccess(await readStoredConfig(ConfigKeys.AGENT_ACCESS.key), known);
  await setConfig(ConfigKeys.AGENT_ACCESS.key, access);
  const changes = diffFields(auditFields(before), auditFields(access));
  if (changes.length > 0) {
    recordAudit({
      action: 'agent.access_changed',
      entityType: 'agent_settings',
      entityId: 'agent-access',
      entityLabel: 'Agent access',
      summary: 'Changed agent access and instructions',
      changes,
    });
  }
  return { ...access, tools };
}

function auditFields(access: AgentAccessConfig): Record<string, unknown> {
  const notes = Object.fromEntries(Object.entries(access.toolNotes).map(([tool, note]) => [`toolNotes.${tool}`, note]));
  return { mcpEnabled: access.mcpEnabled, restEnabled: access.restEnabled, instructions: access.instructions, ...notes };
}
