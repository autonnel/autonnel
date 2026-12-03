import { recordPageContentChange } from '@/lib/audit/snapshot';
import { PageLockedError } from '@/lib/pages/page-lock';
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { listObjectsByPrefix } from '@/lib/s3';
import { getSiteUploadContextByPage, buildUrlFromContext } from '@/lib/services/site-upload';

export const GET = defineRoute('GET /api/page/:pageId/assets', { feature: 'PAGES' }, async ({ params }) => {
  const { pageId } = params;
  const db = getTenantPrisma();
  const page = await db.page.findFirst({ where: { id: pageId } });
  if (!page) throw new ApiError(404, 'Page not found');

  // Storage is optional: with none configured the asset browser shows an empty
  // list rather than erroring (a fresh install has no uploads yet).
  const uploadCtx = await getSiteUploadContextByPage(page.id);
  const s3Config = uploadCtx?.s3Config;
  if (!uploadCtx || !s3Config) return { assets: [] };
  const prefix = `pages/${pageId}/assets/`;
  const items = await listObjectsByPrefix(prefix, s3Config);
  return {
    assets: items.map((it) => ({
      src: buildUrlFromContext(it.key, uploadCtx),
      size: it.size,
      key: it.key,
    })),
  };
});

export const DELETE = defineRoute('DELETE /api/page/:pageId/assets', { feature: 'PAGES' }, async ({ params, query }) => {
  const { pageId } = params;
  const assetId = query.get('assetId');
  if (!assetId) throw new ApiError(400, 'assetId required');

  const db = getTenantPrisma();
  const page = await db.page.findFirst({ where: { id: pageId } });
  if (!page) throw new ApiError(404, 'Page not found');
  if (page.lockedAt) throw new PageLockedError([page.id]);

  const result = await db.pageAsset.deleteMany({ where: { id: assetId, pageId: pageId! } });
  if (result.count === 0) throw new ApiError(404, 'Asset not found');
  recordPageContentChange(page, `Deleted an asset of page "${page.name}"`, { field: 'assetDeleted', before: assetId, after: null });
  return { success: true } as const;
});
