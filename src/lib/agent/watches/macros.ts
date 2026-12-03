import type { AuditEntryView } from '@/lib/audit/types';
import { resolveDateMacros } from './dates';

export const EVENT_MACRO_FIELDS = ['entityId', 'entityType', 'entityLabel', 'action', 'actorUserId', 'occurredAt'] as const;

const ANY_EVENT_MACRO = /^\$event(\.|$)/;
const VALID_EVENT_MACRO = new RegExp(`^\\$event\\.(${EVENT_MACRO_FIELDS.join('|')}|context(\\.[A-Za-z0-9_]+)+)$`);

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value !== null && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

const ANY_ITEM_MACRO = /^\$item(\.|$)/;
const VALID_ITEM_MACRO = /^\$item(\.[A-Za-z0-9_]+)+$/;

export function usesItemMacro(value: unknown): boolean {
  return strings(value).some((s) => ANY_ITEM_MACRO.test(s));
}

export function itemMacroErrors(value: unknown): string[] {
  return strings(value)
    .filter((s) => ANY_ITEM_MACRO.test(s) && !VALID_ITEM_MACRO.test(s))
    .map((s) => JSON.stringify(s));
}

export function usesEventMacro(value: unknown): boolean {
  return strings(value).some((s) => ANY_EVENT_MACRO.test(s));
}

export function eventMacroErrors(value: unknown): string[] {
  return strings(value)
    .filter((s) => ANY_EVENT_MACRO.test(s) && !VALID_EVENT_MACRO.test(s))
    .map((s) => JSON.stringify(s));
}

function lookup(root: unknown, path: string[]): unknown {
  let at: unknown = root;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return null;
    at = (at as Record<string, unknown>)[key];
  }
  return at !== null && typeof at === 'object' ? null : (at ?? null);
}

function resolve(value: unknown, macro: RegExp, root: unknown): unknown {
  if (typeof value === 'string') return macro.test(value) ? lookup(root, value.split('.').slice(1)) : value;
  if (Array.isArray(value)) return value.map((v) => resolve(v, macro, root));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, macro, root)]));
  }
  return value;
}

// Macros resolve to scalars only: an object or array path gives null.
export function resolveEventMacros(args: Record<string, unknown>, entry: AuditEntryView): Record<string, unknown> {
  return resolve(args, VALID_EVENT_MACRO, entry) as Record<string, unknown>;
}

export function resolveItemMacros(args: Record<string, unknown>, item: unknown): Record<string, unknown> {
  return resolve(args, VALID_ITEM_MACRO, item) as Record<string, unknown>;
}

// True when an $item macro in args has no scalar value on this item: the step is then not run.
export function itemMacroMissing(args: Record<string, unknown>, item: unknown): boolean {
  return strings(args).some((s) => VALID_ITEM_MACRO.test(s) && lookup(item, s.split('.').slice(1)) === null);
}

// Dates first, so an entity label or item field that looks like "$today-1" stays text.
export function resolveWatchArgs(
  args: Record<string, unknown>,
  now: Date,
  timezone: string,
  entry?: AuditEntryView,
  item?: unknown,
): Record<string, unknown> {
  const dated = resolveDateMacros(args, now, timezone);
  const evented = entry ? resolveEventMacros(dated, entry) : dated;
  return item !== undefined ? resolveItemMacros(evented, item) : evented;
}

// What a judge sees as `event`: the entry without request details.
export function eventJudgeData(entry: AuditEntryView) {
  return {
    seq: entry.seq,
    occurredAt: entry.occurredAt,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    entityLabel: entry.entityLabel,
    summary: entry.summary,
    actorKind: entry.actorKind,
    actorUserId: entry.actorUserId,
    actorLabel: entry.actorLabel,
    changes: entry.changes,
    context: entry.context ? { pages: entry.context.pages } : null,
  };
}
