import { withConfigAuditGroup } from '@/lib/config/config-audit';
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getConfig, setConfig, deleteConfig } from '@/lib/config/get-config';
import { ConfigKeys } from '@/lib/config/keys';
import { maskSecretKey, type SiteS3Config } from '@/lib/s3';
import { getSiteStaticUrl, staticSubdomainError } from '@/lib/static-url';
import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { verifyStorageConfig } from '@/lib/storage/verify-storage';
import type { StorageConfigWire } from '@/contracts/settings';

const STORAGE_KEY = 'storage.s3';

export const GET = defineRoute('GET /api/settings/storage', { feature: 'SETTINGS_STORAGE' }, async (): Promise<StorageConfigWire | null> => {
  const config = await getConfig<SiteS3Config>(STORAGE_KEY);
  if (!config) return null;
  return {
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.bucket,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey ? maskSecretKey(config.secretAccessKey) : '',
    keyPrefix: config.keyPrefix ?? '',
  };
});

export const PUT = defineRoute('PUT /api/settings/storage', { feature: 'SETTINGS_STORAGE' }, async ({ input }): Promise<StorageConfigWire> => withConfigAuditGroup('Storage', async () => {
  if (!input || typeof input !== 'object') throw new ApiError(400, 'Invalid body');
  if (!input.endpoint || !input.bucket || !input.accessKeyId) {
    throw new ApiError(400, 'endpoint, bucket and accessKeyId are required');
  }

  let secretAccessKey = input.secretAccessKey || '';
  if (secretAccessKey.includes('****')) {
    const existing = await getConfig<SiteS3Config>(STORAGE_KEY);
    secretAccessKey = existing?.secretAccessKey || '';
  }
  if (!secretAccessKey) throw new ApiError(400, 'secretAccessKey is required');

  const keyPrefix = typeof input.keyPrefix === 'string' ? input.keyPrefix : '';

  const merged: SiteS3Config = {
    endpoint: input.endpoint,
    region: input.region || 'auto',
    bucket: input.bucket,
    accessKeyId: input.accessKeyId,
    secretAccessKey,
    keyPrefix,
  };

  const staticDomain =
    typeof input.staticDomain === 'string' && input.staticDomain.trim().length > 0
      ? input.staticDomain.trim()
      : null;
  const staticError = staticDomain ? staticSubdomainError(staticDomain) : null;
  if (staticError) throw new ApiError(400, staticError);

  // Verify what the primary domain would serve; skipped when that is a relative URL.
  const primary = await getBasePrisma().domain.findFirst({
    where: { tenantId: getCurrentTenantId(), isPrimary: true },
    select: { host: true },
  });
  const staticBase = getSiteStaticUrl(staticDomain, primary?.host ?? null);
  const verify = await verifyStorageConfig(merged, staticBase);
  if (!verify.ok) throw new ApiError(400, verify.error);

  await setConfig(STORAGE_KEY, merged);
  if (staticDomain) {
    await setConfig(ConfigKeys.DEFAULT_CDN_URL.key, staticDomain);
  } else {
    await deleteConfig(ConfigKeys.DEFAULT_CDN_URL.key);
  }

  return {
    endpoint: merged.endpoint,
    region: merged.region,
    bucket: merged.bucket,
    accessKeyId: merged.accessKeyId,
    secretAccessKey: maskSecretKey(merged.secretAccessKey),
    keyPrefix: merged.keyPrefix ?? '',
    staticDomain,
    test: verify.detail,
  };
}));

export const DELETE = defineRoute('DELETE /api/settings/storage', { feature: 'SETTINGS_STORAGE' }, async () => {
  await deleteConfig(STORAGE_KEY);
  return { success: true } as const;
});
