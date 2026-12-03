import { z } from 'zod';
import { getConfig } from '@/lib/config/get-config';
import { ConfigKeys } from '@/lib/config/keys';

export interface AgentAccessConfig {
  mcpEnabled: boolean;
  restEnabled: boolean;
  instructions: string;
  toolNotes: Record<string, string>;
}

export const AGENT_INSTRUCTIONS_MAX = 8000;
export const TOOL_NOTE_MAX = 2000;

export class AgentAccessValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentAccessValidationError';
  }
}

function cleanNotes(notes: Record<string, unknown>, knownTools: readonly string[]): Record<string, string> {
  const known = new Set(knownTools);
  const out: Record<string, string> = {};
  for (const [name, note] of Object.entries(notes)) {
    if (!known.has(name) || typeof note !== 'string') continue;
    const trimmed = note.trim();
    if (trimmed) out[name] = trimmed;
  }
  return out;
}

export function parseAgentAccess(raw: unknown, knownTools: readonly string[]): AgentAccessConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  let mcpEnabled = typeof obj.mcpEnabled === 'boolean' ? obj.mcpEnabled : true;
  let restEnabled = typeof obj.restEnabled === 'boolean' ? obj.restEnabled : true;
  if (!mcpEnabled && !restEnabled) {
    mcpEnabled = true;
    restEnabled = true;
  }
  const notes = obj.toolNotes && typeof obj.toolNotes === 'object' ? (obj.toolNotes as Record<string, unknown>) : {};
  return {
    mcpEnabled,
    restEnabled,
    instructions: typeof obj.instructions === 'string' ? obj.instructions.trim() : '',
    toolNotes: cleanNotes(notes, knownTools),
  };
}

const inputSchema = z.object({
  mcpEnabled: z.boolean(),
  restEnabled: z.boolean(),
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX, `Instructions must be at most ${AGENT_INSTRUCTIONS_MAX} characters`),
  toolNotes: z.record(
    z.string(),
    z.string().max(TOOL_NOTE_MAX, `Each tool note must be at most ${TOOL_NOTE_MAX} characters`),
  ),
});

export function validateAgentAccessInput(input: unknown, knownTools: readonly string[]): AgentAccessConfig {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new AgentAccessValidationError(parsed.error.issues[0]?.message ?? 'Invalid settings');
  const v = parsed.data;
  if (!v.mcpEnabled && !v.restEnabled) {
    throw new AgentAccessValidationError('Keep at least one of MCP and the REST API enabled');
  }
  return {
    mcpEnabled: v.mcpEnabled,
    restEnabled: v.restEnabled,
    instructions: v.instructions.trim(),
    toolNotes: cleanNotes(v.toolNotes, knownTools),
  };
}

export async function getAgentAccess(knownTools: readonly string[]): Promise<AgentAccessConfig> {
  return parseAgentAccess(await getConfig(ConfigKeys.AGENT_ACCESS.key), knownTools);
}

export function composeToolDescription(builtIn: string, note: string | undefined): string {
  return note ? `${builtIn}\n\nOperator instructions: ${note}` : builtIn;
}
