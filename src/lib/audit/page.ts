import { FEATURES } from '@/lib/rbac/config';
import { userHasFeature } from '@/lib/rbac/service';
import { getSiteTimezone } from '@/lib/config/keys';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { AUDIT_RANGES } from './query';

export interface AuditActorOption {
  id: string;
  label: string;
}

export interface AuditActorOptions {
  users: AuditActorOption[];
  keys: AuditActorOption[];
}

export const AUDIT_PAGE_PARAMS = ['range', 'from', 'to', 'actorKind', 'actorUserId', 'apiKeyId', 'action', 'entityType', 'entityId', 'q'] as const;
export type AuditPageQuery = Partial<Record<(typeof AUDIT_PAGE_PARAMS)[number], string>>;

export interface AuditLogPageProps {
  timezone: string;
  actors: AuditActorOptions;
  initialQuery: AuditPageQuery;
}

interface PageDeps {
  hasFeature: (userId: string, feature: string) => Promise<boolean>;
  actorOptions: () => Promise<AuditActorOptions>;
  timezone: () => Promise<string>;
}

async function loadActorOptions(): Promise<AuditActorOptions> {
  const db = getTenantPrisma();
  const [memberships, keys] = await Promise.all([
    db.membership.findMany({ select: { userId: true } }),
    db.apiKey.findMany({ select: { id: true, name: true, prefix: true }, orderBy: { createdAt: 'asc' } }),
  ]);
  const userIds = memberships.map((m: { userId: string }) => m.userId);
  const users = userIds.length
    ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
    : [];
  const byLabel = (a: AuditActorOption, b: AuditActorOption) => a.label.localeCompare(b.label);
  return {
    users: users.map((u: { id: string; name: string | null; email: string }) => ({ id: u.id, label: u.name || u.email })).sort(byLabel),
    keys: keys.map((k: { id: string; name: string | null; prefix: string }) => ({ id: k.id, label: k.name || k.prefix })),
  };
}

const defaultDeps: PageDeps = {
  hasFeature: userHasFeature,
  actorOptions: loadActorOptions,
  timezone: getSiteTimezone,
};

export async function loadAuditLogPage(
  auth: { authenticated: boolean; user?: { id: string } | null },
  params: URLSearchParams,
  deps: PageDeps = defaultDeps,
): Promise<{ redirect: string } | { props: AuditLogPageProps }> {
  if (!auth.authenticated || !auth.user) return { redirect: '/login' };
  if (!(await deps.hasFeature(auth.user.id, FEATURES.SETTINGS_AUDIT))) return { redirect: '/' };
  const initialQuery: AuditPageQuery = {};
  for (const key of AUDIT_PAGE_PARAMS) {
    const value = params.get(key)?.trim();
    if (value) initialQuery[key] = value.slice(0, 200);
  }
  if (initialQuery.range && !(AUDIT_RANGES as readonly string[]).includes(initialQuery.range)) delete initialQuery.range;
  const [actors, timezone] = await Promise.all([deps.actorOptions(), deps.timezone()]);
  return { props: { timezone, actors, initialQuery } };
}
