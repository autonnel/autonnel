import type { SiteS3Config } from '@/lib/s3';
import { StorageNotConfiguredError } from '@/lib/s3';
import { getConfig } from './get-config';
import { getBasePrisma } from '@/lib/db';
import { resolveDomainStorage, toCompleteS3Config, type ResolvedDomainStorage } from './domain-storage';
import { runWithTenant, tryGetTenantId } from '@/lib/tenant/context';

export interface StorageContext {
  s3Config: SiteS3Config | null;
  staticDomain: string | null;
  primaryDomain: string | null;
  staticBase: string;
}

export async function getS3Config(): Promise<SiteS3Config | null> {
  const value = await getConfig<SiteS3Config>('storage.s3');
  return toCompleteS3Config(value);
}

export async function requireS3Config(): Promise<SiteS3Config> {
  const cfg = await getS3Config();
  if (!cfg) throw new StorageNotConfiguredError();
  return cfg;
}

export async function getStorageContext(): Promise<StorageContext> {
  const r = await resolveDomainStorage(null);
  return toContext(r);
}

function toContext(r: ResolvedDomainStorage): StorageContext {
  return {
    s3Config: r.s3Config,
    staticDomain: r.staticSubdomain,
    primaryDomain: r.host,
    staticBase: r.staticBase,
  };
}

export async function getStorageContextByPage(pageId: string): Promise<StorageContext | null> {
  const prisma = getBasePrisma();
  const page = await prisma.page.findUnique({
    where: { id: pageId },
    select: { tenantId: true },
  });
  if (!page) return null;
  const current = tryGetTenantId();
  if (current && current !== page.tenantId) return null;
  return runWithTenant(page.tenantId, async () => {
    const link = await prisma.pageDomain.findFirst({
      where: { pageId, isDefault: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { domain: { select: { host: true, staticSubdomain: true, storage: true } } },
    });
    return toContext(await resolveDomainStorage(link?.domain ?? null));
  });
}
