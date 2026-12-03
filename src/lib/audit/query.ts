import { z } from 'zod';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { AuditFilter } from './repository';
import { AUDIT_ACTOR_KINDS, type AuditActorKind, type AuditEntryView } from './types';

export const AUDIT_RANGES = ['24h', '7d', '30d', '365d'] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];
export const AUDIT_DEFAULT_RANGE: AuditRange = '7d';

const RANGE_MS: Record<AuditRange, number> = {
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '365d': 365 * 86_400_000,
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const id = z.string().trim().min(1).max(200);

export const auditQueryShape = {
  range: z.enum(AUDIT_RANGES).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  actorKind: z.enum(AUDIT_ACTOR_KINDS as [AuditActorKind, ...AuditActorKind[]]).optional(),
  actorUserId: id.optional(),
  apiKeyId: id.optional(),
  action: z.string().trim().min(1).max(120).optional(),
  entityType: z.string().trim().min(1).max(60).optional(),
  entityId: id.optional(),
  q: z.string().max(200).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).optional(),
};

export const auditQuerySchema = z.object(auditQueryShape).strict();
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export class AuditQueryError extends Error {}

export function parseAuditQuery(input: unknown): AuditQuery {
  const parsed = auditQuerySchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  throw new AuditQueryError(`${where}${issue?.message ?? 'Invalid query'}`);
}

const QUERY_KEYS = Object.keys(auditQueryShape) as Array<keyof AuditQuery>;

export function auditQueryFromSearchParams(params: URLSearchParams): AuditQuery {
  const raw: Record<string, unknown> = {};
  for (const key of QUERY_KEYS) {
    const value = params.get(key);
    if (value === null || value.trim() === '') continue;
    raw[key] = key === 'limit' ? Number(value) : value;
  }
  return parseAuditQuery(raw);
}

function parseBound(value: string, field: 'from' | 'to'): Date {
  const date = DATE_ONLY.test(value)
    ? new Date(`${value}T${field === 'from' ? '00:00:00.000' : '23:59:59.999'}Z`)
    : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AuditQueryError(`${field}: use YYYY-MM-DD (UTC day) or an ISO 8601 time`);
  }
  return date;
}

// Custom from/to win over range; a missing side falls back to the range start or now.
export function toAuditFilter(query: AuditQuery, now: Date = new Date()): AuditFilter & { from: Date; to: Date } {
  const to = query.to ? parseBound(query.to, 'to') : now;
  const from = query.from
    ? parseBound(query.from, 'from')
    : new Date(to.getTime() - RANGE_MS[query.range ?? AUDIT_DEFAULT_RANGE]);
  if (from.getTime() > to.getTime()) throw new AuditQueryError('to is before from');
  const q = query.q?.trim();
  return {
    from,
    to,
    actorKind: query.actorKind,
    actorUserId: query.actorUserId,
    apiKeyId: query.apiKeyId,
    actionPrefix: query.action,
    entityType: query.entityType,
    entityId: query.entityId,
    q: q || undefined,
    cursor: query.cursor,
    limit: query.limit,
  };
}

// An entry is shown when one of its funnels is visible, but it may also name pages of funnels
// the reader cannot see: those are dropped from the view.
export function scopeAuditView(view: AuditEntryView, visible: VisibleFunnels): AuditEntryView {
  if (visible.all || !view.context) return view;
  const allowed = new Set(visible.funnelIds);
  return {
    ...view,
    context: {
      ...view.context,
      funnelIds: view.context.funnelIds.filter((f) => allowed.has(f)),
      pages: view.context.pages.filter((p) => p.funnelId !== null && allowed.has(p.funnelId)),
    },
  };
}
