import { getPrincipal } from '@/modules/identity/published/principal';
import { ApiError } from '@/lib/api/define-route';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { canSeeNote, makeNoteRepository, type NoteRepository, type NoteView, type NoteViewer } from './notes';
import { STORE_OWNER_KEY } from './types';
import { makeNoteViewer } from './viewer';

const SETTINGS_AGENT = toFeatureKey('SETTINGS_AGENT');

export interface MemoryRouteContext {
  principal: Principal;
  settings: boolean;
  notes: NoteRepository;
  viewer(): Promise<NoteViewer>;
}

export function memoryRouteContext(): MemoryRouteContext {
  const principal = getPrincipal();
  if (!principal) throw new ApiError(401, 'Unauthorized');
  let viewer: Promise<NoteViewer> | undefined;
  return {
    principal,
    settings: principal.permissions.has(SETTINGS_AGENT),
    notes: makeNoteRepository(),
    viewer: () => (viewer ??= resolveVisibleFunnels({ id: principal.userId }).then((visible) => makeNoteViewer(principal, visible))),
  };
}

// A note the caller can see, or 404 (same answer for missing and hidden).
export async function visibleNoteOr404(ctx: MemoryRouteContext, id: string): Promise<NoteView> {
  const note = await ctx.notes.get(id);
  if (!note || !(await canSeeNote(note, await ctx.viewer()))) throw new ApiError(404, 'Not found.');
  return note;
}

// Settings → Agent → Memory manages the store core and the notes the caller can see; personal cores stay with their owners.
export async function settingsCanSeeTarget(target: string, ctx?: MemoryRouteContext): Promise<boolean> {
  if (target === `core:${STORE_OWNER_KEY}`) return true;
  if (!target.startsWith('note:') || !ctx) return false;
  const note = await ctx.notes.get(target.slice('note:'.length));
  return !!note && (await canSeeNote(note, await ctx.viewer()));
}

export function requireSettings(ctx: MemoryRouteContext) {
  if (!ctx.settings) throw new ApiError(403, 'Forbidden');
}
