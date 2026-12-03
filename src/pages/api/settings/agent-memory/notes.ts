import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { memoryRouteContext, requireSettings } from '@/lib/agent/memory/access';
import { canSeeNote, parseScopeKey, type NoteScope, type NoteView } from '@/lib/agent/memory/notes';
import { MemoryError } from '@/lib/agent/memory/types';

const PAGE = 50;

// People without Settings: Agent may read the notes of a goal or watch they can see (shown on /agent/watches).
export const GET = defineRoute('GET /api/settings/agent-memory/notes', { feature: 'AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  const ctx = memoryRouteContext();
  const query = new URL(request.url).searchParams;
  const scope = parseScopeKey(query.get('scope'));
  if (query.get('scope') && !scope) throw new ApiError(400, 'Invalid scope.');
  const viewer = await ctx.viewer();
  if (!ctx.settings) {
    const taskScope = scope && (scope.type === 'goal' || scope.type === 'watch');
    if (!taskScope || !(await canSeeNote({ scope }, viewer))) throw new ApiError(403, 'Forbidden');
  }
  const page = await ctx.notes.list({ scope: scope ?? undefined, archived: query.get('archived') === '1', limit: PAGE, cursor: query.get('cursor') ?? undefined });
  const notes: NoteView[] = [];
  for (const note of page.notes) if (await canSeeNote(note, viewer)) notes.push(note);
  return { notes, nextCursor: page.nextCursor };
});

export const POST = defineRoute('POST /api/settings/agent-memory/notes', { feature: 'AGENT' }, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  const ctx = memoryRouteContext();
  requireSettings(ctx);
  const scope = input?.scope as NoteScope | undefined;
  if (!scope || (scope.type !== 'store' && !parseScopeKey(`${scope.type}:${(scope as { id?: string }).id ?? ''}`))) throw new ApiError(400, 'Invalid scope.');
  if (!(await canSeeNote({ scope }, await ctx.viewer()))) throw new ApiError(404, 'Not found.');
  try {
    const note = await ctx.notes.create(
      { title: String(input?.title ?? ''), summary: String(input?.summary ?? ''), body: String(input?.body ?? ''), scope, source: 'person' },
      { kind: 'person', userId, reason: 'Added in Settings' },
    );
    return { note };
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(400, error.message);
    throw error;
  }
});
