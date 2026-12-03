import { allToolDefinitions } from '@/composition/mcp/tools';
import { createLogger } from '@/lib/logger';
import { getPluginAgentTools } from '@/lib/plugins/registry';
import { pluginToolName } from '@/lib/plugins/agent-tool-name';

const log = createLogger('agent:tools');
const warned = new Set<string>();

// Evaluated lazily: the core tool table cannot be imported at plugin registration time (build-time integration).
export function activePluginAgentTools() {
  const core = new Set(allToolDefinitions().map((d) => d.name));
  return getPluginAgentTools().filter(({ pluginName, tool }) => {
    const full = pluginToolName(pluginName, tool.name);
    if (!core.has(full)) return true;
    if (!warned.has(full)) {
      warned.add(full);
      log.warn('plugin agent tool skipped: name collides with a core tool', { tool: full, plugin: pluginName });
    }
    return false;
  });
}

export const WATCH_TOOL_NAMES = [
  'draft_watch',
  'save_watch',
  'update_watch',
  'pause_watch',
  'delete_watch',
  'list_watches',
  'get_watch',
  'list_watch_runs',
  'create_goal',
  'list_goals',
] as const;

export const MEMORY_TOOL_NAMES = ['update_core_memory', 'read_note', 'list_notes', 'save_note', 'update_note', 'archive_note'] as const;

export function knownAgentToolNames(): string[] {
  return [
    ...allToolDefinitions().map((d) => d.name),
    ...activePluginAgentTools().map(({ pluginName, tool }) => pluginToolName(pluginName, tool.name)),
    ...WATCH_TOOL_NAMES,
    ...MEMORY_TOOL_NAMES,
  ];
}

export function pluginAgentToolInfo() {
  return activePluginAgentTools().map(({ pluginName, tool }) => ({
    group: 'Plugins',
    name: pluginToolName(pluginName, tool.name),
    title: tool.title,
    description: tool.description,
  }));
}
