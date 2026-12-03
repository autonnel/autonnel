import type { PrismaClient } from '@prisma/client';
import { getBasePrisma } from '@/lib/db';
import { tryGetTenantId } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { PrismaPageDomainRepository } from '@/modules/authoring/infra/prisma/page-domain-repository';
import { getConfig, setConfig, deleteConfig } from '@/lib/config/get-config';
import { getBrandingLogo, ConfigKeys } from '@/lib/config/keys';
import {
  PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY,
  PAGE_DOMAIN_BACKFILL_MARKER_KEY,
  type BackfillPageDefaultsDeps,
  type BackfillPageDomainsDeps,
} from '@/modules/authoring/application/backfill-page-domains';
import type { BackfillScriptDomainsDeps } from '@/modules/site-config/application/backfill-script-domains';

export function makePageDomainBackfillDeps(tenantId: string): BackfillPageDomainsDeps {
  const db = getBasePrisma();
  return {
    listPageIdsAndSlugs: () => db.page.findMany({ where: { tenantId }, select: { id: true, slug: true } }),
    listDomainIds: async () =>
      (await db.domain.findMany({ where: { tenantId }, select: { id: true } })).map((d) => d.id),
    insertMissing: async (rows) =>
      (await db.pageDomain.createMany({ data: rows.map((r) => ({ ...r, tenantId })), skipDuplicates: true })).count,
    readMarker: async () => (await getConfig<boolean>(PAGE_DOMAIN_BACKFILL_MARKER_KEY)) === true,
    writeMarker: () => setConfig(PAGE_DOMAIN_BACKFILL_MARKER_KEY, true),
  };
}

// Runs inside the tenant context (request or runWithTenant), so the tenant client scopes the repair.
export function makePageDefaultBackfillDeps(tenantId: string): BackfillPageDefaultsDeps {
  const db = getBasePrisma();
  return {
    hasDomains: async () => (await db.domain.count({ where: { tenantId } })) > 0,
    repairDefaults: async () => {
      const current = tryGetTenantId();
      if (current !== tenantId) {
        throw new Error(`Page default repair needs tenant context ${tenantId}, got ${current ?? 'none'}`);
      }
      // Same cast as authoring-runtime: the tenant extension keeps the PrismaClient model API.
      return new PrismaPageDomainRepository(getTenantPrisma() as unknown as PrismaClient, tenantId).repairDefaults();
    },
    readMarker: async () => (await getConfig<boolean>(PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY)) === true,
    writeMarker: () => setConfig(PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY, true),
  };
}

export function makeScriptDomainBackfillDeps(tenantId: string): BackfillScriptDomainsDeps {
  const db = getBasePrisma();
  return {
    listUnassigned: () =>
      db.globalScript.findMany({
        where: { tenantId, domainId: null },
        orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, content: true, position: true, enabled: true, order: true },
      }) as never,
    listDomainIds: async () =>
      (await db.domain.findMany({ where: { tenantId }, select: { id: true } })).map((d) => d.id),
    replaceWithCopies: async (originalIds, copies) => {
      const [created] = await db.$transaction([
        db.globalScript.createMany({ data: copies.map((c) => ({ ...c, tenantId, position: c.position as never })) }),
        db.globalScript.deleteMany({ where: { tenantId, id: { in: originalIds }, domainId: null } }),
      ]);
      return created.count;
    },
  };
}

// The pre-domain global logo belonged to the original brand: hand it to the primary domain once,
// so it no longer follows whichever domain is made primary later.
export async function migrateLegacyBrandLogo(tenantId: string): Promise<boolean> {
  const db = getBasePrisma();
  const legacy = await getBrandingLogo();
  if (!legacy?.url) return false;
  const primary = await db.domain.findFirst({ where: { tenantId, isPrimary: true } });
  if (!primary) return false;
  if (!primary.logoUrl) await db.domain.update({ where: { id: primary.id }, data: { logoUrl: legacy.url } });
  await deleteConfig(ConfigKeys.BRANDING_LOGO.key);
  return true;
}

// Branding and Custom Code became part of each domain's settings; roles that held either permission
// keep that access through the Domains permission.
const MERGED_INTO_DOMAINS = ['SETTINGS_BRANDING', 'SETTINGS_CUSTOM_CODE'];

export async function migrateMergedDomainGrants(tenantId: string): Promise<number> {
  const db = getBasePrisma();
  const roles = await db.role.findMany({ where: { tenantId, grants: { hasSome: MERGED_INTO_DOMAINS } }, select: { id: true, grants: true } });
  for (const role of roles) {
    const grants = [...new Set([...role.grants.filter((g) => !MERGED_INTO_DOMAINS.includes(g)), 'SETTINGS_DOMAINS'])];
    await db.role.update({ where: { id: role.id }, data: { grants } });
  }
  return roles.length;
}

// Orders from before the checkout host was recorded get it from the visitor's entry URL, so domain
// filters and per-brand emails cover them too.
export async function backfillOrderStorefrontHosts(tenantId: string): Promise<number> {
  return getBasePrisma().$executeRaw`
    UPDATE orders
    SET attribution = attribution || jsonb_build_object('storefrontHost', lower(substring(attribution->>'firstSeenUrl' from '^https?://([^/:?#]+)')))
    WHERE "tenantId" = ${tenantId}
      AND attribution IS NOT NULL
      AND NOT (attribution ? 'storefrontHost')
      AND substring(attribution->>'firstSeenUrl' from '^https?://([^/:?#]+)') IS NOT NULL`;
}

const NOINDEX_INHERIT_MARKER_KEY = 'domains.noindex_inherit_done';

// A domain's noindex used to be a plain on/off that the site-wide switch overrode, so a stored false
// never meant "index me": once per tenant it becomes null, which follows the site-wide switch.
export async function migrateDomainNoindexToInherit(tenantId: string): Promise<number | null> {
  if ((await getConfig<boolean>(NOINDEX_INHERIT_MARKER_KEY)) === true) return null;
  const { count } = await getBasePrisma().domain.updateMany({ where: { tenantId, noindex: false }, data: { noindex: null } });
  await setConfig(NOINDEX_INHERIT_MARKER_KEY, true);
  return count;
}
