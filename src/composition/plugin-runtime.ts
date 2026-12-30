import { getBasePrisma } from '../lib/db';
import { getConfig } from '../lib/config/get-config';
import { createLogger } from '../lib/logger';
import { safeFetch } from '../lib/utils/safe-url';
import { runSweep } from '../lib/cron/run-sweep';
import { PLUGIN_CRON_TRIGGER } from '../lib/cron/catalog';
import { getConversionSubscribers, getPluginAuditActions, getPluginCrons, getPluginJobHandlers, getPluginModels, getPluginTaggables } from '../lib/plugins/registry';
import { recordAudit } from '../lib/audit/record';
import type { PluginCache, PluginConversion, PluginModelDelegate, PluginPageRef, PluginRuntime, PluginTagsPort } from '../lib/plugins/types';
import { getCache } from '../lib/adapters/cache';
import { enforceRateLimit, rateLimitKey, RATE_LIMITS } from '../lib/adapters/rate-limit';
import { getCurrentTenantId } from '../lib/tenant/context';
import { getPluginPaymentProvider } from '../lib/plugins/payment-providers';
import { isSecretField } from '../lib/adapters/payment/registry';
import { getPaymentAccountCredentials, listPaymentAccounts, replacePaymentAccountField } from '../lib/payments/accounts';
import { getTenantPrisma } from '../modules/platform/infra/prisma-tenant-extension';
import { recordExternalConversion } from './plugin-external-conversions';
import { makeActivityIngest } from './analytics/make-activity';
import { makePlatform, registerJobHandler } from './make-platform';
import { makeTags } from './make-tags';
import { makePluginLlmPort, makePluginReadPort } from './plugin-read-port';

const logger = createLogger('PluginRuntime');

const PLUGIN_JOB_MAX_ATTEMPTS = 12;
const VISITED_URL_LIMIT = 50;
const VISITED_URL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

type Locals = { cfContext?: { waitUntil(p: Promise<unknown>): void } } | undefined;

export function makePluginRuntime(pluginName: string, locals?: Locals): PluginRuntime {
  const pluginLogger = createLogger(`plugin:${pluginName}`);
  return {
    listPages: async () =>
      (await getTenantPrisma().page.findMany({
        select: { id: true, name: true, slug: true, type: true, status: true },
        orderBy: { updatedAt: 'desc' },
        take: 2000,
      })) as PluginPageRef[],
    getConfig: <T>(key: string) => getConfig<T>(key),
    enqueueJob: async (kind, idempotencyKey, payload) => {
      registerPluginJobHandlers();
      await makePlatform(locals).enqueueJob.enqueue({
        kind,
        idempotencyKey,
        payload,
        maxAttempts: PLUGIN_JOB_MAX_ATTEMPTS,
      });
    },
    fetch: (url, init) =>
      safeFetch(url, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
        timeoutMs: init?.timeoutMs,
      }),
    model: (name) => pluginModel(pluginName, name),
    cache: pluginCache(pluginName),
    paymentAccounts: (slug) => pluginPaymentAccounts(pluginName, slug),
    replacePaymentAccountField: async (slug, accountId, field, expected, value) => {
      const entry = getPluginPaymentProvider(slug);
      const spec = entry?.provider.registration.formFields.find((f) => f.key === field);
      if (entry?.pluginName !== pluginName || !entry.provider.writableAccountFields?.includes(field) || !spec || isSecretField(spec)) {
        throw new Error('Payment account field is not writable by this plugin');
      }
      return replacePaymentAccountField(slug, accountId, field, expected, value);
    },
    read: makePluginReadPort(),
    llm: makePluginLlmPort(),
    recordExternalConversion: async (input) => {
      const [{ makeAcquisitionAds }, { createAdsDepsForRequest }] = await Promise.all([
        import('./make-acquisition-ads'),
        import('./make-ads-deps'),
      ]);
      const ads = await makeAcquisitionAds(await createAdsDepsForRequest(locals as never));
      const { externalConversion } = getTenantPrisma();
      const tenantId = getCurrentTenantId();
      return recordExternalConversion(input, {
        db: {
          externalConversion: {
            createMany: ({ data, skipDuplicates }) =>
              externalConversion.createMany({ data: data.map((row) => ({ ...row, tenantId })), skipDuplicates }),
            updateMany: (args) => externalConversion.updateMany(args),
          },
        },
        recordConversion: (conversion) => ads.recordConversion.recordConversion(conversion),
      });
    },
    recordActivityEvent: async (event) => {
      if (event.kind !== 'outbound_click' && !event.kind.startsWith(`plugin:${pluginName}:`)) {
        throw new Error(`plugin ${pluginName} cannot record activity kind ${event.kind}`);
      }
      const { stored } = await makeActivityIngest().recordActivity({ events: [event] });
      if (stored === 0) throw new Error(`activity event ${event.kind} was rejected as invalid`);
    },
    recordAudit: (entry) => {
      if (!Object.hasOwn(getPluginAuditActions(pluginName), entry.event)) {
        throw new Error(`plugin ${pluginName} did not declare audit action ${entry.event} in auditActions`);
      }
      recordAudit({
        action: `plugin.${pluginName}.${entry.event}`,
        entityType: entry.entityType,
        entityId: entry.entityId,
        entityLabel: entry.entityLabel,
        summary: entry.summary,
        changes: entry.changes,
      });
    },
    tags: pluginTags(pluginName),
    refreshAdSpend: async () => {
      const rate = await enforceRateLimit(rateLimitKey('ads:insights:active-refresh'), RATE_LIMITS.ADS_INSIGHTS_ACTIVE_REFRESH);
      if (!rate.allowed) return { started: false, reason: 'cooldown', retryAfterSeconds: Math.max(1, Math.ceil(rate.retryAfterSeconds)) };
      const { beginManualAdInsightsSync } = await import('./trigger-manual-ad-insights-sync');
      if (await beginManualAdInsightsSync({ locals, scope: 'active' })) return { started: true };
      return { started: false, reason: 'busy', retryAfterSeconds: 30 };
    },
    logger: {
      info: (message, meta) => pluginLogger.info(message, meta),
      warn: (message, meta) => pluginLogger.warn(message, meta),
      error: (message, meta) => pluginLogger.error(message, meta),
    },
  };
}

function pluginTags(pluginName: string): PluginTagsPort {
  const own = (type: string) => {
    if (!getPluginTaggables().some((t) => t.pluginName === pluginName && t.taggable.type === type)) {
      throw new Error(`plugin ${pluginName} did not register taggable type ${type}`);
    }
    return makeTags();
  };
  return {
    attributes: async (type, ids) => own(type).attributesOf(type, ids),
    set: async (type, id, patch, label) => own(type).set(type, id, patch, label),
  };
}

function pluginModel(pluginName: string, name: string): PluginModelDelegate {
  if (!getPluginModels(pluginName).includes(name)) {
    throw new Error(`plugin ${pluginName} did not declare model ${name} in its schemaExtension`);
  }
  const delegate = (getTenantPrisma() as unknown as Record<string, PluginModelDelegate | undefined>)[
    name.charAt(0).toLowerCase() + name.slice(1)
  ];
  if (!delegate) {
    throw new Error(`model ${name} is missing from the Prisma client; run \`autonnel schema:compose\` and regenerate it`);
  }
  return delegate;
}

function pluginCache(pluginName: string): PluginCache {
  const scoped = (key: string) => `plugin:${pluginName}:${getCurrentTenantId()}:${key}`;
  return {
    get: (key) => getCache().get(scoped(key)),
    set: (key, value, ttlSeconds) => getCache().set(scoped(key), value, ttlSeconds),
    delete: (key) => getCache().delete(scoped(key)),
  };
}

// Account-level config only: settings plus decrypted credentials, never the per-domain binding fields.
async function pluginPaymentAccounts(pluginName: string, slug: string): Promise<Array<{ id: string; config: Record<string, string> }>> {
  if (getPluginPaymentProvider(slug)?.pluginName !== pluginName) {
    throw new Error(`payment provider ${slug} is not registered by plugin ${pluginName}`);
  }
  const accounts = (await listPaymentAccounts(slug)).filter((a) => a.isActive);
  return Promise.all(
    accounts.map(async (a) => ({
      id: a.id,
      config: { ...(a.settings as Record<string, string>), ...((await getPaymentAccountCredentials(a.id)) ?? {}) },
    })),
  );
}

// Each cron is its own sweep: a throw is logged and isolated, and the lock plus interval marker are per cron.
// `trigger` is the cron expression of the scheduled invocation; omitted for manual / HTTP runs.
export async function runPluginCrons(trigger?: string): Promise<number> {
  if (trigger !== undefined && trigger !== PLUGIN_CRON_TRIGGER) return 0;
  let ran = 0;
  for (const { pluginName, cron } of getPluginCrons()) {
    const schedule = { intervalMs: cron.intervalMs, lockTtlSeconds: cron.lockTtlSeconds ?? Math.ceil(cron.intervalMs / 1000) };
    const done = await runSweep(cron.name, async () => {
      await cron.run(makePluginRuntime(pluginName));
      return true;
    }, schedule);
    if (done) ran++;
  }
  return ran;
}

// Idempotent; every drain entry point calls it via registerAllJobHandlers.
export function registerPluginJobHandlers(): void {
  for (const [kind, entry] of Object.entries(getPluginJobHandlers())) {
    registerJobHandler(kind, (payload) => entry.handle(payload, makePluginRuntime(entry.pluginName)));
  }
}

export async function loadVisitedUrls(tenantId: string, visitorId: string | undefined): Promise<string[]> {
  if (!visitorId) return [];
  const rows = await getBasePrisma().userActivityEvent.findMany({
    where: {
      tenantId,
      visitorId,
      url: { not: null },
      occurredAt: { gte: new Date(Date.now() - VISITED_URL_WINDOW_MS) },
    },
    orderBy: { occurredAt: 'desc' },
    take: VISITED_URL_LIMIT,
    select: { url: true },
  });
  return [...new Set(rows.map((r) => r.url).filter((u): u is string => Boolean(u)))];
}

export function hasConversionSubscribers(): boolean {
  return getConversionSubscribers().length > 0;
}

// Subscribers are expected to only enqueue idempotent jobs, so a failure here is rethrown and the
// caller's at-least-once delivery retries the whole fan-out.
export async function dispatchPluginConversion(conversion: PluginConversion, locals?: Locals): Promise<void> {
  const failures: unknown[] = [];
  for (const subscriber of getConversionSubscribers()) {
    try {
      await subscriber.handle(conversion, makePluginRuntime(subscriber.pluginName, locals));
    } catch (error) {
      logger.error('plugin conversion subscriber failed', {
        plugin: subscriber.pluginName,
        conversionId: conversion.conversionId,
        error,
      });
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} plugin conversion subscriber(s) failed for ${conversion.conversionId}`);
  }
}
