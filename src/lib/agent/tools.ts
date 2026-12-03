import { allToolDefinitions } from '@/composition/mcp/tools';
import { filterAvailableTools } from '@/composition/mcp/tool-definition';
import { userFacingToolMessage } from '@/composition/mcp/user-facing-error';
import { makePluginRuntime } from '@/composition/plugin-runtime';
import { composeToolDescription, getAgentAccess } from '@/lib/agent-access/config';
import { featureGrantKey, pluginToolName } from '@/lib/plugins/agent-tool-name';
import { activePluginAgentTools, knownAgentToolNames } from './tool-names';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { ToolAccessError, type AgentTool } from './loop';
import { parseArgs } from './proposals';
import { defaultWatchLlm } from './watches/default-llm';
import type { WatchLlm } from './watches/llm-judge';
import { makeGoalRepository } from './goals/repository';
import { makeWatchRepository } from './watches/repository';
import { watchAgentTools } from './watches/tools';
import { memoryAgentTools } from './memory/tools';
import { makeMemoryRepository } from './memory/repository';
import { makeNoteRepository, type NoteViewer } from './memory/notes';
import { makeNoteViewer } from './memory/viewer';
import { listGuides } from './memory/guides';
import { makeMemorySuggestions } from './memory/suggestions';

export { pluginToolName, knownAgentToolNames };
export { pluginAgentToolInfo } from './tool-names';

const DESTRUCTIVE = /^(delete|remove)_/;

// User-facing failures (refusals, locked pages, validation) keep their message for the model
// and the card; anything else stays a generic failure.
async function mapRequestError<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const message = userFacingToolMessage(error);
    if (message !== null) throw new ToolAccessError(message);
    throw error;
  }
}

export async function buildAgentTools(input: {
  principal: Principal;
  visible: VisibleFunnels;
  locals: unknown;
  linkOrigin?: string | null;
  watchLlm?: WatchLlm;
  // The conversation the tools serve; a goal started from it is tied to it.
  conversationId?: string | null;
  // Scheduled watch runs pass false: their AI judges must not draft or list watches.
  watchTools?: boolean;
  // Goal reviews pass false: memory changes only when a person asks, so they get the read tools only.
  memoryWrites?: boolean;
}): Promise<AgentTool[]> {
  const { principal, visible, locals } = input;
  const access = await getAgentAccess(knownAgentToolNames());
  const allowed = (requiredFeature: string, respectsFunnelVisibility?: boolean) =>
    principal.permissions.has(toFeatureKey(featureGrantKey(requiredFeature))) && (visible.all || !!respectsFunnelVisibility);
  const tools = new Map<string, AgentTool>();
  const add = (tool: AgentTool) => {
    if (tools.has(tool.name)) throw new Error(`Duplicate agent tool name: ${tool.name}`);
    tools.set(tool.name, {
      ...tool,
      description: composeToolDescription(tool.description, access.toolNotes[tool.name]),
    });
  };

  const permitted = allToolDefinitions().filter((def) => allowed(def.requiredFeature, def.respectsFunnelVisibility));
  for (const def of await filterAvailableTools(permitted)) {
    const write = !!def.writeAccess;
    const preview = def.preview;
    add({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      run: (args) => mapRequestError(() => def.handler(parseArgs(def.inputSchema, args), { locals })),
      kind: write ? 'write' : 'read',
      ...(write ? {
        title: def.title,
        destructive: DESTRUCTIVE.test(def.name),
        preview: preview ? (args: unknown) => mapRequestError(() => preview(args, { locals })) : undefined,
      } : {}),
    });
  }

  for (const { pluginName, tool } of activePluginAgentTools()) {
    if (!allowed(tool.requiredFeature, tool.respectsFunnelVisibility)) continue;
    const write = !!tool.writeAccess;
    const preview = tool.preview;
    const ctx = () => ({ runtime: makePluginRuntime(pluginName, locals as never), userId: principal.userId });
    add({
      name: pluginToolName(pluginName, tool.name),
      description: tool.description,
      inputSchema: tool.inputSchema,
      run: (args) => mapRequestError(() => tool.handler(parseArgs(tool.inputSchema, args), ctx())),
      kind: write ? 'write' : 'read',
      ...(write ? {
        title: tool.title,
        destructive: DESTRUCTIVE.test(tool.name),
        preview: preview ? (args: unknown) => mapRequestError(() => preview(args, ctx())) : undefined,
      } : {}),
    });
  }

  if (input.watchTools !== false && principal.permissions.has(toFeatureKey('AGENT_WATCHES'))) {
    const readTools = [...tools.values()].filter((t) => t.kind === 'read');
    for (const tool of watchAgentTools({
      principal,
      visible,
      readTools,
      repository: makeWatchRepository,
      linkOrigin: input.linkOrigin ?? null,
      now: () => new Date(),
      llm: input.watchLlm ?? defaultWatchLlm(),
      goals: makeGoalRepository,
      conversationId: () => input.conversationId ?? null,
    })) {
      add(tool);
    }
  }

  if (input.watchTools !== false && principal.permissions.has(toFeatureKey('AGENT'))) {
    let viewer: NoteViewer | undefined;
    for (const tool of memoryAgentTools({
      principal,
      visible,
      repository: makeMemoryRepository,
      notes: makeNoteRepository,
      suggestions: makeMemorySuggestions,
      viewer: () => (viewer ??= makeNoteViewer(principal, visible)),
      guides: listGuides,
      conversationId: () => input.conversationId ?? null,
    })) {
      if (input.memoryWrites === false && tool.kind === 'write') continue;
      add(tool);
    }
  }

  return [...tools.values()];
}
