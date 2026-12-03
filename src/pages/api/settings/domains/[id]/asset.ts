import type { APIRoute } from 'astro';
import { withAuth, jsonResponse, jsonError } from '@/lib/api-helpers';
import { FEATURES } from '@/lib/rbac';
import { uploadToS3WithKey, buildStaticUrl, StorageNotConfiguredError } from '@/lib/s3';
import { getStorageContext, requireS3Config } from '@/lib/config/storage';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { makeSiteConfig } from '@/composition/make-site-config';
import { DomainNotFoundError } from '@/modules/site-config/application/manage-domains.service';

const KINDS = {
  logo: { field: 'logoUrl', maxBytes: 5 * 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] },
  favicon: { field: 'faviconUrl', maxBytes: 1024 * 1024, types: ['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/svg+xml', 'image/webp'] },
} as const;

const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
};

// Uploads a domain's logo or favicon to storage and stores its public URL on the domain.
// The image is stored as-is: browsers scale a single favicon for every icon slot.
export const POST: APIRoute = withAuth(FEATURES.SETTINGS_DOMAINS, async (ctx) => {
  const id = ctx.params.id;
  if (!id) return jsonError('Domain id is required', 400);
  const form = await ctx.request.formData();
  const kind = KINDS[String(form.get('kind')) as keyof typeof KINDS];
  const file = form.get('file');
  if (!kind) return jsonError('kind must be logo or favicon', 400);
  if (!(file instanceof File)) return jsonError('No file provided', 400);
  if (!(kind.types as readonly string[]).includes(file.type)) return jsonError(`Invalid file type: ${file.type || 'unknown'}`, 400);
  if (file.size > kind.maxBytes) return jsonError(`File too large. Maximum size is ${kind.maxBytes / 1024 / 1024}MB`, 400);

  const { domains } = makeSiteConfig();
  const existing = (await domains.list()).find((d) => d.id === id);
  if (!existing) return jsonError('Domain not found', 404);
  try {
    const s3Config = await requireS3Config();
    const storage = await getStorageContext();
    const key = `branding/${getCurrentTenantId()}/${id}/${kind.field === 'logoUrl' ? 'logo' : 'favicon'}-${crypto.randomUUID()}.${EXT[file.type]}`;
    await uploadToS3WithKey(new Uint8Array(await file.arrayBuffer()), key, file.type, s3Config);
    const url = buildStaticUrl(key, storage.staticBase);
    if (!/^https:\/\//i.test(url)) {
      return jsonError('Uploaded, but the public URL is not https. Set the static domain in Settings > Storage, or use a fallback default domain with its own root domain.', 400);
    }
    const updated = await domains.updateIdentity(id, { ...existing.identity, [kind.field]: url });
    return jsonResponse({ id: updated.id, domain: updated.host, isPrimary: updated.isPrimary, ...updated.identity });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return jsonError(err.message, 412);
    if (err instanceof DomainNotFoundError) return jsonError('Domain not found', 404);
    throw err;
  }
});
