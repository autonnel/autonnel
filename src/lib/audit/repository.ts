import { getBasePrisma } from '@/lib/db';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { AuditActorKind, AuditChange, AuditContext, AuditEntryView } from './types';
import { auditVisibilityWhere } from './visibility';

export const AUDIT_RETENTION_MS = 365 * 24 * 60 * 60_000;
export const AUDIT_PAGE_MAX = 200;
export const AUDIT_EXPORT_MAX = 10_000;
const PAGE_DEFAULT = 50;
const EXPORT_CHUNK = 1000;

export interface AuditFilter {
  from?: Date;
  to?: Date;
  actorKind?: AuditActorKind;
  actorUserId?: string;
  apiKeyId?: string;
  actionPrefix?: string;
  entityType?: string;
  entityId?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface AuditEventQuery {
  tenantId: string;
  after: bigint;
  // Rows inserted within this many ms of the database's now() are left for a later read.
  lagMs: number;
  actions: string[];
  entityType?: string;
  entityIds?: string[];
  limit: number;
}

export interface AuditHistoryQuery {
  actions: string[];
  entityType?: string;
  entityIds?: string[];
  since: Date;
  limit: number;
}

export type AuditPendingQuery = Omit<AuditEventQuery, 'lagMs' | 'limit'>;

export interface AuditEventSource {
  read(query: AuditEventQuery): Promise<AuditEntryView[]>;
  // Any matching entry after `after`, including ones still inside the lag window.
  hasAfter(query: AuditPendingQuery): Promise<boolean>;
  latestSeq(tenantId: string): Promise<bigint>;
}

export interface AuditViewer {
  visible: VisibleFunnels;
}

interface Cursor {
  at: Date;
  id: string;
}

const encodeCursor = (c: Cursor) => Buffer.from(`${c.at.toISOString()}|${c.id}`, 'utf8').toString('base64url');

function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  const date = new Date(at ?? '');
  return id && !Number.isNaN(date.getTime()) ? { at: date, id } : null;
}

function whereFor(filter: AuditFilter, viewer: AuditViewer, cursor: Cursor | null): { AND: Record<string, unknown>[] } {
  const and: Record<string, unknown>[] = [];
  if (filter.from) and.push({ occurredAt: { gte: filter.from } });
  if (filter.to) and.push({ occurredAt: { lte: filter.to } });
  if (filter.actorKind) and.push({ actorKind: filter.actorKind });
  if (filter.actorUserId) and.push({ actorUserId: filter.actorUserId });
  if (filter.apiKeyId) and.push({ apiKeyId: filter.apiKeyId });
  if (filter.actionPrefix) and.push({ action: { startsWith: filter.actionPrefix } });
  if (filter.entityType) and.push({ entityType: filter.entityType });
  if (filter.entityId) and.push({ entityId: filter.entityId });
  const q = filter.q?.trim();
  if (q) {
    and.push({ OR: [{ summary: { contains: q, mode: 'insensitive' } }, { entityLabel: { contains: q, mode: 'insensitive' } }] });
  }
  const visibility = auditVisibilityWhere(viewer.visible);
  if (visibility) and.push(visibility);
  if (cursor) and.push({ OR: [{ occurredAt: { lt: cursor.at } }, { occurredAt: cursor.at, id: { lt: cursor.id } }] });
  return { AND: and };
}

type Row = Record<string, any>;

export class AuditRepository {
  constructor(
    private readonly db: any,
    private readonly baseDb?: any,
  ) {}

  private async query(filter: AuditFilter, viewer: AuditViewer, cursor: Cursor | null, take: number): Promise<Row[]> {
    return this.db.auditLog.findMany({
      where: whereFor(filter, viewer, cursor),
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  async list(filter: AuditFilter, viewer: AuditViewer): Promise<{ rows: AuditEntryView[]; nextCursor: string | null }> {
    const limit = Math.max(1, Math.min(AUDIT_PAGE_MAX, Math.floor(filter.limit ?? PAGE_DEFAULT)));
    const rows = await this.query(filter, viewer, decodeCursor(filter.cursor), limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      rows: await this.toViews(page),
      nextCursor: rows.length > limit && last ? encodeCursor({ at: new Date(last.occurredAt), id: last.id }) : null,
    };
  }

  async exportRows(filter: AuditFilter, viewer: AuditViewer, max: number = AUDIT_EXPORT_MAX): Promise<AuditEntryView[]> {
    const out: Row[] = [];
    let cursor: Cursor | null = null;
    while (out.length < max) {
      const take = Math.min(EXPORT_CHUNK, max - out.length);
      const rows = await this.query(filter, viewer, cursor, take);
      out.push(...rows.slice(0, take));
      const last = rows[rows.length - 1];
      if (rows.length < take || !last) break;
      cursor = { at: new Date(last.occurredAt), id: last.id };
    }
    return this.toViews(out.slice(0, max));
  }

  // Entries after `after` in seq order. Reading stops at the first entry inserted within `lagMs` of the database
  // clock: a row with a lower seq can still be committing then, and the cursor must not pass it. recordedAt is a
  // database default and the cut uses the database's now(), so worker clock skew cannot shrink the window.
  async readEvents(q: AuditEventQuery): Promise<AuditEntryView[]> {
    if (q.actions.length === 0 || q.limit <= 0) return [];
    const rows: Row[] = await this.db.auditLog.findMany({
      where: {
        tenantId: q.tenantId,
        seq: { gt: q.after },
        action: { in: q.actions },
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.entityIds?.length ? { entityId: { in: q.entityIds } } : {}),
      },
      orderBy: { seq: 'asc' },
      take: q.limit,
    });
    if (rows.length === 0) return [];
    const [{ dbNow }] = (await this.db.$queryRaw`SELECT now() AS "dbNow"`) as { dbNow: Date }[];
    const until = new Date(dbNow).getTime() - q.lagMs;
    const fresh = rows.findIndex((r) => new Date(r.recordedAt).getTime() > until);
    return this.toViews(fresh === -1 ? rows : rows.slice(0, fresh));
  }

  async hasEventsAfter(q: AuditPendingQuery): Promise<boolean> {
    if (q.actions.length === 0) return false;
    const row = await this.db.auditLog.findFirst({
      where: {
        tenantId: q.tenantId,
        seq: { gt: q.after },
        action: { in: q.actions },
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.entityIds?.length ? { entityId: { in: q.entityIds } } : {}),
      },
      select: { id: true },
    });
    return row !== null;
  }

  // Newest first: the history an event watch is drafted and backtested against.
  async recentEvents(q: AuditHistoryQuery, viewer: AuditViewer): Promise<AuditEntryView[]> {
    if (q.actions.length === 0 || q.limit <= 0) return [];
    const and: Record<string, unknown>[] = [{ action: { in: q.actions } }];
    if (q.entityType) and.push({ entityType: q.entityType });
    if (q.entityIds?.length) and.push({ entityId: { in: q.entityIds } });
    and.push({ occurredAt: { gte: q.since } });
    const visibility = auditVisibilityWhere(viewer.visible);
    if (visibility) and.push(visibility);
    const rows: Row[] = await this.db.auditLog.findMany({ where: { AND: and }, orderBy: { seq: 'desc' }, take: q.limit });
    return this.toViews(rows);
  }

  async latestSeq(tenantId: string): Promise<bigint> {
    const res = await this.db.auditLog.aggregate({ where: { tenantId }, _max: { seq: true } });
    return BigInt(res._max.seq ?? 0);
  }

  async deleteBefore(cutoff: Date): Promise<number> {
    const db = this.baseDb ?? getBasePrisma();
    const res = await db.auditLog.deleteMany({ where: { occurredAt: { lt: cutoff } } });
    return res.count;
  }

  private async toViews(rows: Row[]): Promise<AuditEntryView[]> {
    const userIds = [...new Set(rows.map((r) => r.actorUserId).filter(Boolean))] as string[];
    const keyIds = [...new Set(rows.map((r) => r.apiKeyId).filter(Boolean))] as string[];
    const [users, keys] = await Promise.all([
      userIds.length
        ? this.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
        : [],
      keyIds.length
        ? this.db.apiKey.findMany({ where: { id: { in: keyIds } }, select: { id: true, name: true, prefix: true } })
        : [],
    ]);
    const userLabel = new Map<string, string>(users.map((u: Row) => [u.id, u.name || u.email]));
    const keyLabel = new Map<string, string>(keys.map((k: Row) => [k.id, k.name || k.prefix]));

    const actorLabel = (r: Row): string => {
      const user = r.actorUserId ? (userLabel.get(r.actorUserId) ?? 'Deleted user') : null;
      switch (r.actorKind as AuditActorKind) {
        case 'session':
          return user ?? 'Unknown user';
        case 'rest':
        case 'mcp': {
          const key = (r.apiKeyId && keyLabel.get(r.apiKeyId)) || 'Deleted API key';
          return user ? `${key} (${user})` : key;
        }
        case 'agent':
          return user ? `Assistant for ${user}` : 'Assistant';
        case 'watch':
          return user ? `Watch by ${user}` : 'Watch';
        case 'cron':
          return 'Scheduled task';
        case 'cli':
          return 'CLI';
        default:
          return 'System';
      }
    };

    return rows.map((r) => ({
      id: r.id,
      seq: String(r.seq),
      occurredAt: new Date(r.occurredAt).toISOString(),
      actorKind: r.actorKind as AuditActorKind,
      actorUserId: r.actorUserId ?? null,
      apiKeyId: r.apiKeyId ?? null,
      agentActionId: r.agentActionId ?? null,
      actorLabel: actorLabel(r),
      ip: r.ip ?? null,
      userAgent: r.userAgent ?? null,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId ?? null,
      entityLabel: r.entityLabel ?? null,
      summary: r.summary,
      changes: (r.changes as AuditChange[] | null) ?? null,
      context: (r.context as AuditContext | null) ?? null,
      requestPath: r.requestPath ?? null,
    }));
  }
}

// Cross-tenant reader for event watches: every query names its tenant.
export function makeAuditEventSource(db: any = getBasePrisma()): AuditEventSource {
  const repo = new AuditRepository(db);
  return { read: (q) => repo.readEvents(q), hasAfter: (q) => repo.hasEventsAfter(q), latestSeq: (tenantId) => repo.latestSeq(tenantId) };
}

export function makeAuditRepository(): AuditRepository {
  return new AuditRepository(getTenantPrisma());
}
