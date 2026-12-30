import { setRuntimeEnv } from "../lib/runtime/env";
import { runWithTenant, runCollectingAudit, getCurrentTenantId } from "../lib/tenant/context";
import { DEFAULT_TENANT } from "../modules/shared-kernel";
import { makePlatform } from "./make-platform";
import { OutboxDrainService } from "../modules/platform/infra/outbox-event-publisher";
import { getBasePrisma } from "../lib/db";
import { createLogger } from "../lib/logger";
import { runCatalogSyncSweep } from "../modules/commerce-gateway/infra/cron-handlers";
import { makeCommerceCronDeps } from "./make-commerce-gateway";
import { makePaymentsReconcile, makeDeferredCaptureDeps } from "./make-payments";
import { runPaymentReconcileSweep } from "../modules/payments/application/reconcile-cron";
import { runDeferredCaptureSweep } from "../modules/payments/application/capture-deferred-cron";
import { reconcilePendingHostedUpsells, runStripeMergedHandoffSweep } from "./make-upsell";
import { runMessagingRetrySweep } from "./make-messaging";
import { makeAcquisitionAds } from "./make-acquisition-ads";
import { createAdsDepsForRequest } from "./make-ads-deps";
import { runAdInsightsSweep } from "./run-ad-insights-sweep";
import { registerRecallCron } from "../modules/recall/infra/cron/process-due-touches.cron";
import { makeRecall } from "./make-recall";
import { createRecallDepsForCron } from "./make-recall-deps";
import { makeOrderFulfillment } from "./make-order-fulfillment";
import { buildOrderFulfillmentCronDeps } from "./order-fulfillment-cron-deps";
import { registerAllJobHandlers } from "./register-job-handlers";
import { makeEventDelivery } from "./make-event-delivery";
import { runMaintenanceSweeps } from "./run-maintenance-sweeps";
import { runConversionAnalysisSweep } from "./analytics/run-conversion-analysis";
import { refreshAutoRates } from "../lib/currency/rates";
import { getCurrencySettings } from "../lib/currency/settings";
import { markSweepRan, runSweep } from "../lib/cron/run-sweep";
import { runPluginCrons } from "./plugin-runtime";
import { findTenantSweepCandidates, type TenantSweep, type TenantSweepCandidates } from "./tenant-sweep-candidates";

const log = createLogger("Scheduled");

async function runCommerceSweeps(): Promise<void> {
  const deps = makeCommerceCronDeps();
  await runCatalogSyncSweep({ makeSyncCatalogService: deps.makeSyncCatalogService, pageSize: 100 });
}

async function runAdSweeps(): Promise<void> {
  // Hourly spend/click reporting sync. Without this sweep a Cloudflare deployment with no
  // external scheduler never pulls insights: the HTTP /api/cron/ad-insights endpoint is the
  // only other driver, and it depends on the operator wiring one up themselves.
  const hourlyAds = await runSweep("ads.insights", async () => {
    const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
    const swept = await runAdInsightsSweep(ads);
    if (swept.connections) log.info("ads.insights swept", { ...swept });
    return swept;
  });
  // Between hourly sweeps, accounts that are spending are re-pulled every 5 minutes.
  if (hourlyAds) await markSweepRan("ads.insights.active");
  else {
    await runSweep("ads.insights.active", async () => {
      const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
      return ads.syncInsights.syncActive();
    });
  }
}

export interface ScheduledOptions {
  // For hosts serving several tenants from one database: the tenants to run tenant-scoped sweeps
  // for. Such a host runs plugin crons itself. Without it everything runs for the default tenant.
  tenantIds?: readonly string[];
}

type ForTenants = (sweep: TenantSweep, run: () => Promise<unknown>) => Promise<void>;

async function makeForTenants(tenantIds: readonly string[] | undefined): Promise<ForTenants> {
  if (!tenantIds) return async (_sweep, run) => { await run(); };
  let candidates: TenantSweepCandidates;
  try {
    candidates = await findTenantSweepCandidates(tenantIds);
  } catch (error) {
    // Queued jobs and events still drain in this tick; tenant sweeps wait for the next one.
    log.error("tenant sweep candidates failed", { error });
    return async () => {};
  }
  return async (sweep, run) => {
    for (const tenantId of candidates[sweep]) {
      try {
        await runWithTenant(tenantId, run);
      } catch (error) {
        log.error("tenant sweep failed", { sweep, tenantId, error });
      }
    }
  };
}

// One scheduled tick, shared by the Workers `scheduled` handler and the Node in-process scheduler.
// `trigger` is the cron expression of the invocation (undefined for manual runs).
export async function runScheduled(env: Record<string, unknown>, trigger?: string, options: ScheduledOptions = {}): Promise<void> {
  setRuntimeEnv(env);
  const tickStartedAt = Date.now();
  await runWithTenant(DEFAULT_TENANT, () => runCollectingAudit({ kind: "cron" }, async () => {
    registerAllJobHandlers();
    const { pollPendingJobs, eventPublisher } = makePlatform();
    void eventPublisher;
    const forTenants = await makeForTenants(options.tenantIds);

    // Spend sync runs beside the other sweeps instead of after them: queued behind them it used
    // to start about 4 minutes into the tick, which added that much to how stale spend could get.
    const adsSweeps = forTenants("ads", runAdSweeps).catch((error) => log.error("ad sweeps failed", { error }));

    // Abandoned PayPal merged upsells: capture the held order before the job poll runs the handoff.
    await forTenants("payments", () => runSweep("orders.auto-capture", async () => {
      const dc = makeDeferredCaptureDeps();
      const swept = await runDeferredCaptureSweep({ ...dc, cutoff: new Date(Date.now() - 20 * 60_000), limit: 50 });
      if (swept.captured || swept.failed) log.info("orders.auto-capture swept", swept);
      // Before the merged push sweep so a paid hosted-page upsell is part of the pushed order.
      const hosted = await reconcilePendingHostedUpsells();
      if (hosted.captured || hosted.errors) log.info("orders.hosted-upsell swept", hosted);
    }));

    // Abandoned Stripe merged upsells: enqueue the held single ecommerce push (drained by the poll below).
    await forTenants("payments", () => runSweep("ecommerce.push-retry", async () => {
      const swept = await runStripeMergedHandoffSweep();
      if (swept.pushed || swept.failed) log.info("ecommerce.merged-push swept", swept);
    }));

    // Retryable conversion postbacks: re-enqueue the due PENDING ones so the poll below dispatches
    // them in this same tick. Without this sweep the ONLY driver is the HTTP /api/cron/postbacks
    // endpoint, so a Cloudflare deployment with no external scheduler never retries a postback.
    await forTenants("ads.postback", () => runSweep("ads.postback", async () => {
      const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
      const swept = await ads.retrySweep.retrySweep({ limit: 100 });
      if (swept.processed) log.info("ads.postback swept", swept);
    }));

    // The job poll fans out across multiple catalog jobs (ads.postback / ecommerce / media image),
    // so it runs error-isolated but unlocked rather than under a single sweep lock.
    const ran = await runSweep("jobs.poll", () => pollPendingJobs.poll());

    await forTenants("analytics.conversion", () => runSweep("analytics.conversion", async () => {
      const ca = await runConversionAnalysisSweep();
      if (ca.ran) log.info("analytics.conversion swept", { sessions: ca.result?.sessionsAnalyzed });
    }));

    await forTenants("currency.rates", () => runSweep("currency.rates", async () => {
      if ((await getCurrencySettings()).mode !== "auto") return;
      const { written } = await refreshAutoRates();
      if (written) log.info("currency.rates refreshed", { written });
    }));

    const drained = await runSweep("outbox.drain", () =>
      new OutboxDrainService(getBasePrisma(), makeEventDelivery()).drain(),
    );

    await forTenants("commerce.catalog-sync", () => runSweep("commerce.catalog-sync", () => runCommerceSweeps()));

    await forTenants("payments", () => runSweep("payment.event-compensation", () =>
      runPaymentReconcileSweep(() => makePaymentsReconcile()),
    ));

    await forTenants("fulfillment.sync", () => runSweep("fulfillment.sync", async () => {
      const orderCtx = makeOrderFulfillment(await buildOrderFulfillmentCronDeps());
      const result = await orderCtx.syncFulfillmentStatus.sweep();
      log.info("order.fulfillment.sync swept", result);
    }));

    await forTenants("email.dispatch", () => runSweep("email.dispatch", async () => {
      const result = await runMessagingRetrySweep();
      log.info("messaging.retry swept", result);
    }));

    await forTenants("recall.dispatch", () => runSweep("recall.dispatch", async () => {
      const recallCron = registerRecallCron();
      const recall = makeRecall(await createRecallDepsForCron(env, getCurrentTenantId()));
      const result = await recallCron.run(recall);
      log.info("recall.due_touch swept", result);
    }));

    // Async video generation rides on the generic jobs.poll sweep above (Job.defer re-queues each poll).

    try {
      const pluginCronsRan = options.tenantIds ? 0 : await runPluginCrons(trigger);
      if (pluginCronsRan) log.info("plugin crons swept", { ran: pluginCronsRan });
    } catch (error) {
      log.error("plugin crons failed", { error });
    }

    await forTenants("agent.watches", () => runSweep("agent.watches", async () => {
      const { runAgentWatchesTick } = await import("./run-agent-watches");
      const swept = await runAgentWatchesTick({ startedAt: tickStartedAt });
      if (swept.claimed || swept.markedDue || swept.reviewed || swept.suggested || swept.memoryPasses) log.info("agent.watches swept", swept);
    }));

    await runSweep("maintenance.jobs", async () => {
      const swept = await runMaintenanceSweeps();
      if (swept.jobs || swept.dispatch || swept.engagement || swept.watchRuns || swept.watchKeys || swept.auditLog || swept.checkoutSessions) log.info("maintenance cleanup swept", swept);
    });

    await adsSweeps;

    log.info("scheduled tick complete", { jobsRan: ran ?? 0, outboxDrained: drained ?? 0 });
  }));
}
