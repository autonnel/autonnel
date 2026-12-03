import { runWithRequestDb, disposeRequestDb, requestMemo } from '@/lib/db';
import { runWithTenant, getCurrentTenantId } from '@/lib/tenant/context';
import { createLogger } from '@/lib/logger';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { InternalTrigger } from '@/modules/acquisition-ads/domain/mapping/event-mapping-profile';
import { makeAcquisitionAds } from './make-acquisition-ads';
import { createAdsDepsForRequest } from './make-ads-deps';

const log = createLogger('FunnelStepConversions');

interface CfLocals {
  cfContext?: { waitUntil(p: Promise<unknown>): void };
}

type RecordInput = Parameters<Awaited<ReturnType<typeof makeAcquisitionAds>>['recordConversion']['recordConversion']>[0];

// Funnel-step triggers have no default mapping (only Purchase does), so an enabled rule in the
// active profile is the exact condition for any postback. Checked inline so a storefront view
// with nothing mapped costs one indexed read instead of a background task.
export async function hasEnabledRule(trigger: InternalTrigger): Promise<boolean> {
  const row = await requestMemo(`event-mapping:active:${getCurrentTenantId()}`, () =>
    (getTenantPrisma() as unknown as {
      eventMappingProfile: { findFirst(args: unknown): Promise<{ rules: unknown } | null> };
    }).eventMappingProfile.findFirst({ where: { isActive: true }, select: { rules: true } }),
  );
  const rules = Array.isArray(row?.rules) ? (row!.rules as Array<{ trigger?: string; enabled?: boolean }>) : [];
  return rules.some((r) => r.enabled && r.trigger === trigger);
}

// Storefront page views: the postback is recorded after the response on its own request-db scope
// (the request's pool is disposed when the page returns), same pattern as the ad insights backfill.
export async function recordStorefrontStepConversion(locals: unknown, input: RecordInput): Promise<void> {
  try {
    if (!(await hasEnabledRule(input.trigger))) return;
  } catch (err) {
    log.warn('mapping lookup failed; skipping step postback', { trigger: input.trigger, error: err });
    return;
  }
  const tenantId = getCurrentTenantId();
  const task = runWithRequestDb(async () => {
    try {
      await runWithTenant(tenantId, async () => {
        const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
        await ads.recordConversion.recordConversion(input);
      });
    } finally {
      await disposeRequestDb();
    }
  }).catch((err) => {
    log.error('step postback failed', { trigger: input.trigger, funnelId: input.funnelId, error: err });
  });
  const waitUntil = (locals as CfLocals)?.cfContext?.waitUntil;
  if (waitUntil) waitUntil.call((locals as CfLocals).cfContext, task);
  else void task;
}

export function storefrontStepTriggers(pageType: string | null | undefined): InternalTrigger[] {
  return (pageType ?? '').toUpperCase() === 'CHECKOUT' ? ['PageView', 'CheckoutView'] : ['PageView'];
}
