import type { APIRoute } from 'astro';
import { featureDenial } from '@/lib/api/feature-denial';
import { makeAiMediaUpload, PageNotFoundError } from '@/composition/make-ai-media-deps';
import { StorageNotConfiguredError } from '@/lib/s3';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { createLogger } from '@/lib/logger';

const logger = createLogger('MediaUploadRoute');

const ALLOWED = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'];
const MAX_SIZE = 50 * 1024 * 1024;

export const POST: APIRoute = async (ctx) => {
  const denied = featureDenial('PAGES');
  if (denied) return denied;
  const form = await ctx.request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) return new Response(JSON.stringify({ error: 'file required' }), { status: 400 });
  if (!ALLOWED.includes(file.type)) return new Response(JSON.stringify({ error: 'invalid_type' }), { status: 400 });
  if (file.size > MAX_SIZE) return new Response(JSON.stringify({ error: 'too_large' }), { status: 400 });

  const rawPageId = form.get('pageId');
  const pageId = typeof rawPageId === 'string' && rawPageId ? rawPageId : undefined;
  if (pageId) {
    const page = await getTenantPrisma().page.findFirst({ where: { id: pageId }, select: { id: true } });
    if (!page) return new Response(JSON.stringify({ error: 'page_not_found' }), { status: 404 });
  }

  try {
    const upload = await makeAiMediaUpload(ctx, pageId ? { pageId } : {});
    const { assetId, url } = await upload.store({
      bytes: new Uint8Array(await file.arrayBuffer()),
      contentType: file.type,
    });
    return new Response(JSON.stringify({ assetId, url }), { status: 200, headers: { 'content-type': 'application/json' } });
  } catch (err) {
    if (err instanceof PageNotFoundError) {
      return new Response(JSON.stringify({ error: 'page_not_found' }), { status: 404 });
    }
    if (err instanceof StorageNotConfiguredError) {
      return new Response(JSON.stringify({ error: err.message, code: err.code }), {
        status: 412,
        headers: { 'content-type': 'application/json' },
      });
    }
    logger.error('upload failed', { error: err });
    return new Response(JSON.stringify({ error: 'internal_error' }), { status: 500 });
  }
};
