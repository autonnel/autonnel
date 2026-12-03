import { getAuditActor, runToolCallAudit } from '@/lib/tenant/context';
import { recordAudit } from './record';

// The request fallback for one tool call: MCP answers over SSE before the tool runs, so the
// middleware cannot see it. A successful write tool that wrote no semantic entry gets one here.
export async function runAuditedToolCall<T>(tool: { name: string; writeAccess: boolean }, fn: () => Promise<T>): Promise<T> {
  if (!tool.writeAccess) return fn();
  const { result, semanticWritten } = await runToolCallAudit(fn);
  if (!semanticWritten) recordToolFallback(tool.name);
  return result;
}

function recordToolFallback(name: string): void {
  try {
    const actor = getAuditActor();
    if (actor.kind === 'system' || (!actor.userId && !actor.apiKeyId)) return;
    recordAudit({
      action: 'request',
      entityType: 'request',
      summary: `${actor.kind.toUpperCase()} tool ${name}`,
      changes: [{ field: 'tool', before: null, after: name }],
    });
  } catch {
    // The fallback never affects the tool result.
  }
}
