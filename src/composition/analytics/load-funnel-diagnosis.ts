import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { CLICK_ID_MATCH } from '@/lib/dashboard/funnel-stats-queries';
import { diagnoseFunnel, type DiagnosisStep, type DiagnosisVisit } from '@/lib/analytics/funnel-diagnosis';
import { orderStepsByWorkflow, workflowRankForType } from '@/lib/funnel-step-order';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

const MAX_VISITS = 20_000;
const LANDING_RANK = workflowRankForType('LANDING');
const ERROR_RANK = workflowRankForType('ERROR');

export interface FunnelDiagnosisQuery {
  // A funnel id, or its exact name in any letter case.
  funnel: string;
  start: Date;
  end: Date;
  clickIdOnly: boolean;
  visible: VisibleFunnels;
}

interface FunnelRow {
  id: string;
  name: string;
  steps: unknown;
}

type StepJson = { stepSlug?: string; pageId?: string };

const stepsOf = (f: FunnelRow): StepJson[] =>
  Array.isArray(f.steps) ? (f.steps as StepJson[]).filter((s) => !!s && typeof s === 'object' && !!s.pageId) : [];

async function loadVisits(funnelId: string, pageIds: string[], landingIds: string[], query: FunnelDiagnosisQuery) {
  const cohort = query.clickIdOnly
    ? `AND e."visitorId" IN (
         SELECT ce."visitorId" FROM "user_activity_events" ce
          WHERE ce."tenantId" = $1 AND ce."occurredAt" BETWEEN $2 AND $3 AND ce."pageId" = ANY($4)
            AND ce."kind" = 'page_view' AND ${CLICK_ID_MATCH})`
    : '';
  const rows = await getBasePrisma().$queryRawUnsafe<DiagnosisVisit[]>(
    `SELECT e."pageId" AS "pageId", e."funnelId" AS "funnelId", e."visitorId" AS "visitorId",
            MIN(e."occurredAt") AS "firstAt", MAX(e."occurredAt") AS "lastAt",
            BOOL_OR(e."kind" <> 'page_leave') AS viewed,
            BOOL_OR(e."kind" = 'page_leave' AND e."metadata"->'engagement' IS NOT NULL) AS measured,
            BOOL_OR(e."kind" = 'page_leave' AND COALESCE(e."metadata"->'engagement'->>'interactions', '') LIKE '%:cta"%') AS clicked,
            MAX((e."metadata"->'engagement'->>'activeMs')::float8) AS "activeMs",
            MAX((e."metadata"->'engagement'->>'maxScrollPct')::float8) AS "maxScrollPct"
       FROM "user_activity_events" e
      WHERE e."tenantId" = $1 AND e."occurredAt" BETWEEN $2 AND $3 AND e."pageId" = ANY($4)
        AND (e."pageId" = ANY($5) OR e."funnelId" = $6)
        AND e."kind" IN ('page_view', 'page_leave', 'checkout_view') ${cohort}
      GROUP BY 1, 2, 3
      ORDER BY MIN(e."occurredAt") DESC
      LIMIT ${MAX_VISITS + 1}`,
    getCurrentTenantId(), query.start, query.end, pageIds, landingIds, funnelId,
  );
  return { visits: rows.slice(0, MAX_VISITS), truncated: rows.length > MAX_VISITS };
}

// Null when no visible funnel matches; `ambiguous` lists the ids when a name matches several.
export async function loadFunnelDiagnosis(query: FunnelDiagnosisQuery) {
  const db = getTenantPrisma();
  const funnels = (await db.funnel.findMany({ select: { id: true, name: true, steps: true } })) as FunnelRow[];
  const visibleIds = query.visible.all ? null : new Set(query.visible.funnelIds ?? []);
  const canSee = (id: string) => !visibleIds || visibleIds.has(id);
  const wanted = query.funnel.trim();
  const byId = funnels.find((f) => f.id === wanted && canSee(f.id));
  const matches = byId ? [byId] : funnels.filter((f) => canSee(f.id) && f.name.trim().toLowerCase() === wanted.toLowerCase());
  if (matches.length === 0) return null;
  if (matches.length > 1) return { ambiguous: matches.map((f) => f.id) };
  const funnel = matches[0];

  const raw = stepsOf(funnel);
  const pages = (await db.page.findMany({
    where: { id: { in: raw.map((s) => s.pageId!) } },
    select: { id: true, name: true, type: true },
  })) as Array<{ id: string; name: string; type: string }>;
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const typeById = new Map(pages.map((p) => [p.id, p.type]));
  const steps: DiagnosisStep[] = orderStepsByWorkflow(raw, typeById)
    .filter((s) => pageById.has(s.pageId!) && workflowRankForType(typeById.get(s.pageId!)) < ERROR_RANK)
    .map((s) => {
      const page = pageById.get(s.pageId!)!;
      return {
        stepSlug: s.stepSlug ?? null,
        pageId: page.id,
        name: page.name,
        type: page.type,
        landing: workflowRankForType(page.type) === LANDING_RANK,
        alsoStepOf: funnels.filter((f) => f.id !== funnel.id && stepsOf(f).some((o) => o.pageId === page.id)).map((f) => f.id),
      };
    });

  const { visits, truncated } = await loadVisits(funnel.id, steps.map((s) => s.pageId), steps.filter((s) => s.landing).map((s) => s.pageId), query);
  const result = diagnoseFunnel({ funnelId: funnel.id, steps, visits, start: query.start, end: query.end });

  const nameById = new Map(funnels.map((f) => [f.id, f.name]));
  const describeOther = (id: string | null | undefined) => {
    if (!id) return { id: null, name: 'no funnel' };
    return canSee(id) ? { id, name: nameById.get(id) ?? 'deleted funnel' } : { id: null, name: 'a funnel you cannot see' };
  };
  return {
    funnel: { id: funnel.id, name: funnel.name },
    bucket: result.bucket,
    findings: result.findings.map(({ otherFunnelId, ...f }) => ({
      ...f,
      pageName: f.pageId ? pageById.get(f.pageId)?.name ?? null : null,
      ...(otherFunnelId !== undefined ? { otherFunnel: describeOther(otherFunnelId) } : {}),
    })),
    steps: result.steps.map((s) => ({
      ...s,
      recordedUnderOtherFunnels: s.recordedUnderOtherFunnels.map(({ funnelId, ...stats }) => ({ funnel: describeOther(funnelId), ...stats })),
    })),
    truncated,
  };
}
