export interface DiagnosisVisit {
  pageId: string;
  funnelId: string | null;
  visitorId: string;
  firstAt: Date;
  lastAt: Date;
  viewed: boolean;
  // The page reported how the visit went; clicks, time and scroll are only known for these.
  measured: boolean;
  clicked: boolean;
  activeMs: number | null;
  maxScrollPct: number | null;
}

export interface DiagnosisStep {
  stepSlug: string | null;
  pageId: string;
  name: string;
  type: string;
  landing: boolean;
  // Other funnels that use this page as a step now.
  alsoStepOf: string[];
}

export interface DiagnosisInput {
  funnelId: string;
  steps: DiagnosisStep[];
  visits: DiagnosisVisit[];
  start: Date;
  end: Date;
}

export interface PageGroupStats {
  visitors: number;
  measured: number;
  clickedButton: number;
  continuedToNext: number | null;
  medianActiveSeconds: number | null;
  medianScrollPct: number | null;
  reachedBottom: number;
}

export interface FindingDraft {
  code: 'no_visits' | 'split_attribution' | 'shared_page' | 'clicks_stopped' | 'no_clicks' | 'clicks_without_arrival' | 'small_sample';
  pageId: string | null;
  otherFunnelId?: string | null;
  detail: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Few enough buckets that the whole answer fits the assistant's tool result limit.
const BUCKETS = [
  { label: 'hour', ms: HOUR_MS, maxRange: 1.1 * DAY_MS },
  { label: '6 hours', ms: 6 * HOUR_MS, maxRange: 7.1 * DAY_MS },
  { label: 'day', ms: DAY_MS, maxRange: 14.1 * DAY_MS },
  { label: '7 days', ms: 7 * DAY_MS, maxRange: Infinity },
];
const BOTTOM_PCT = 95;
const MIN_NO_CLICK_SAMPLE = 20;
const MIN_SILENT_RUN = 10;
const CHANCE_LIMIT = 0.01;
const MIN_LOST_CLICKS = 5;
const SMALL_SAMPLE = 30;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const numbers = (values: Array<number | null>) => values.filter((v): v is number => v !== null);
const visitorCount = (visits: DiagnosisVisit[]) => new Set(visits.map((v) => v.visitorId)).size;

function mergeByVisitor(visits: DiagnosisVisit[]): DiagnosisVisit[] {
  const merged = new Map<string, DiagnosisVisit>();
  for (const v of visits) {
    const seen = merged.get(v.visitorId);
    if (!seen) {
      merged.set(v.visitorId, { ...v });
      continue;
    }
    if (v.firstAt < seen.firstAt) seen.firstAt = v.firstAt;
    if (v.lastAt > seen.lastAt) seen.lastAt = v.lastAt;
    seen.viewed ||= v.viewed;
    seen.measured ||= v.measured;
    seen.clicked ||= v.clicked;
    seen.activeMs = Math.max(...numbers([seen.activeMs, v.activeMs]), -1);
    if (seen.activeMs < 0) seen.activeMs = null;
    seen.maxScrollPct = Math.max(...numbers([seen.maxScrollPct, v.maxScrollPct]), -1);
    if (seen.maxScrollPct < 0) seen.maxScrollPct = null;
  }
  return [...merged.values()].sort((a, b) => a.firstAt.getTime() - b.firstAt.getTime());
}

function continuedCheck(nextVisits: DiagnosisVisit[] | null): ((v: DiagnosisVisit) => boolean) | null {
  if (!nextVisits) return null;
  const lastSeen = new Map(mergeByVisitor(nextVisits).map((v) => [v.visitorId, v.lastAt.getTime()]));
  return (v) => (lastSeen.get(v.visitorId) ?? -Infinity) >= v.firstAt.getTime();
}

function groupStats(visits: DiagnosisVisit[], continued: ((v: DiagnosisVisit) => boolean) | null): PageGroupStats {
  const people = mergeByVisitor(visits);
  const measured = people.filter((v) => v.measured);
  const active = median(numbers(measured.map((v) => v.activeMs)));
  return {
    visitors: people.length,
    measured: measured.length,
    clickedButton: measured.filter((v) => v.clicked).length,
    continuedToNext: continued ? people.filter(continued).length : null,
    medianActiveSeconds: active === null ? null : Math.round(active / 1000),
    medianScrollPct: median(numbers(measured.map((v) => v.maxScrollPct))),
    reachedBottom: measured.filter((v) => (v.maxScrollPct ?? 0) >= BOTTOM_PCT).length,
  };
}

function timeline(visits: DiagnosisVisit[], continued: ((v: DiagnosisVisit) => boolean) | null, start: Date, bucketMs: number) {
  const buckets = new Map<number, DiagnosisVisit[]>();
  for (const v of mergeByVisitor(visits)) {
    const index = Math.max(0, Math.floor((v.firstAt.getTime() - start.getTime()) / bucketMs));
    buckets.set(index, [...(buckets.get(index) ?? []), v]);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([index, list]) => ({
    from: new Date(start.getTime() + index * bucketMs).toISOString(),
    visitors: list.length,
    measured: list.filter((v) => v.measured).length,
    clickedButton: list.filter((v) => v.measured && v.clicked).length,
    continuedToNext: continued ? list.filter(continued).length : null,
  }));
}

// Visitors since the last click are only worth reporting when the earlier click rate makes that
// silence unlikely to be chance.
function clicksStopped(visits: DiagnosisVisit[]) {
  const measured = mergeByVisitor(visits).filter((v) => v.measured);
  const lastIndex = measured.map((v) => v.clicked).lastIndexOf(true);
  if (lastIndex < 0) return null;
  const before = measured.slice(0, lastIndex + 1);
  const after = measured.slice(lastIndex + 1);
  const clicked = before.filter((v) => v.clicked).length;
  if (clicked < 3 || after.length < MIN_SILENT_RUN) return null;
  if ((1 - clicked / before.length) ** after.length > CHANCE_LIMIT) return null;
  return {
    lastClickAt: measured[lastIndex].lastAt,
    before: before.length,
    clicked,
    after: after.length,
    afterReachedBottom: after.filter((v) => (v.maxScrollPct ?? 0) >= BOTTOM_PCT).length,
  };
}

export function diagnoseFunnel(input: DiagnosisInput) {
  const { funnelId, steps, visits } = input;
  const range = input.end.getTime() - input.start.getTime();
  const bucket = BUCKETS.find((b) => range <= b.maxRange)!;
  const findings: FindingDraft[] = [];
  const own = visits.filter((v) => v.funnelId === funnelId);

  const out = steps.map((step, i) => {
    const next = steps[i + 1] ?? null;
    const onPage = visits.filter((v) => v.pageId === step.pageId);
    const mine = onPage.filter((v) => v.funnelId === funnelId);
    const continued = continuedCheck(next ? visits.filter((v) => v.pageId === next.pageId) : null);
    const all = step.landing ? onPage : mine;

    const others = new Map<string | null, DiagnosisVisit[]>();
    if (step.landing) {
      for (const v of onPage) if (v.funnelId !== funnelId) others.set(v.funnelId, [...(others.get(v.funnelId) ?? []), v]);
    }

    for (const [otherFunnelId, list] of others) {
      const wentOnHere = new Set(own.filter((v) => v.pageId !== step.pageId).map((v) => v.visitorId));
      const split = visitorCount(list.filter((v) => wentOnHere.has(v.visitorId)));
      if (split > 0) {
        findings.push({
          code: 'split_attribution',
          pageId: step.pageId,
          otherFunnelId,
          detail: `${visitorCount(list)} visitors of this page were recorded under another funnel, and ${split} of them were recorded in this funnel on its other pages. Reports count a second landing page only when both visits are in the same funnel, so these people are missing from LP2 and from this funnel's LP1. ${otherFunnelId !== null && step.alsoStepOf.includes(otherFunnelId) ? 'The page is still a step of that funnel, so this continues.' : 'The page is no longer a step of that funnel, so only past visits are affected.'}`,
        });
      }
    }
    if (step.landing && step.alsoStepOf.length > 0) {
      for (const other of step.alsoStepOf) {
        findings.push({
          code: 'shared_page',
          pageId: step.pageId,
          otherFunnelId: other,
          detail: 'This landing page is also a step of another funnel now. A visit whose address does not name the funnel can be recorded under either one. Give this funnel its own URL, use a copy of the page, or remove the page from the other funnel.',
        });
      }
    }

    if (step.landing && next) {
      const total = groupStats(all, continued);
      const stopped = clicksStopped(all);
      if (stopped) {
        findings.push({
          code: 'clicks_stopped',
          pageId: step.pageId,
          detail: `Button clicks stopped after ${stopped.lastClickAt.toISOString()}: ${stopped.clicked} of ${stopped.before} visitors clicked up to then, 0 of ${stopped.after} since, although ${stopped.afterReachedBottom} of those scrolled to the bottom. This is unlikely to be chance. Check the page on a phone inside the ad platform's app and what changed around that time.`,
        });
      } else if (total.measured >= MIN_NO_CLICK_SAMPLE && total.clickedButton === 0) {
        findings.push({
          code: 'no_clicks',
          pageId: step.pageId,
          detail: `None of ${total.measured} visitors clicked a button or link on this page; ${total.reachedBottom} scrolled to the bottom.`,
        });
      }
      if (total.clickedButton >= MIN_LOST_CLICKS && (total.continuedToNext ?? 0) < total.clickedButton * 0.3) {
        findings.push({
          code: 'clicks_without_arrival',
          pageId: step.pageId,
          detail: `${total.clickedButton} visitors clicked but only ${total.continuedToNext ?? 0} were seen on the next step. The link may point elsewhere or fail: check it with get_page_links and probe_url.`,
        });
      }
    }

    return {
      stepSlug: step.stepSlug,
      pageId: step.pageId,
      name: step.name,
      type: step.type,
      ...groupStats(mine, continued),
      recordedUnderOtherFunnels: [...others].map(([otherFunnelId, list]) => ({ funnelId: otherFunnelId, ...groupStats(list, continued) })),
      ...(step.landing ? { timeline: timeline(all, continued, input.start, bucket.ms) } : {}),
    };
  });

  const first = out[0];
  const firstTotal = first ? first.visitors + first.recordedUnderOtherFunnels.reduce((n, o) => n + o.visitors, 0) : 0;
  if (firstTotal === 0) {
    findings.push({ code: 'no_visits', pageId: first?.pageId ?? null, detail: 'No visits to the first step in this range with these filters.' });
  } else if (firstTotal < SMALL_SAMPLE) {
    findings.push({ code: 'small_sample', pageId: first.pageId, detail: `Only ${firstTotal} visitors on the first step: rates can move a lot by chance.` });
  }
  return { bucket: bucket.label, steps: out, findings };
}
