import { getSiteStaticUrl, type SiteS3Config } from '@/lib/s3';
import { globalStaticFallback } from '@/lib/static-url';
import { getConfig } from './get-config';
import { getDefaultCdnUrl } from './keys';
import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';

export interface DomainStorageInput {
  host: string;
  staticSubdomain: string | null;
  storage: unknown;
}

export interface ResolvedDomainStorage {
  s3Config: SiteS3Config | null;
  staticBase: string;
  staticSubdomain: string | null;
  host: string | null;
}

export function toCompleteS3Config(value: unknown): SiteS3Config | null {
  const v = value as Partial<SiteS3Config> | null | undefined;
  if (!v || !v.endpoint || !v.bucket || !v.accessKeyId || !v.secretAccessKey) return null;
  return v as SiteS3Config;
}

export async function resolveDomainStorage(
  domain: DomainStorageInput | null,
): Promise<ResolvedDomainStorage> {
  const [globalConfig, globalStatic, primary] = await Promise.all([
    getConfig<SiteS3Config>('storage.s3'),
    getDefaultCdnUrl(),
    getBasePrisma().domain.findFirst({
      where: { tenantId: getCurrentTenantId(), isPrimary: true },
      select: { host: true },
    }),
  ]);

  const host = domain?.host ?? primary?.host ?? null;
  const staticSubdomain = domain?.staticSubdomain || globalStaticFallback(globalStatic, primary?.host);
  const s3Config = toCompleteS3Config(domain?.storage) ?? toCompleteS3Config(globalConfig);

  return {
    s3Config,
    staticBase: getSiteStaticUrl(staticSubdomain, host),
    staticSubdomain,
    host,
  };
}
