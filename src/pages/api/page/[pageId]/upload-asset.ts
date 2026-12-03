import type { APIRoute } from 'astro';
import { featureDenial } from '@/lib/api/feature-denial';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { uploadToS3 } from '@/lib/s3';
import { requirePageUploadTarget, buildUrlFromContext } from '@/lib/services/site-upload';
import { recordPageContentChange } from '@/lib/audit/snapshot';

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
  'application/pdf',
];

function err(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export const POST: APIRoute = async ({ params, request }) => {
  const denied = featureDenial('PAGES');
  if (denied) return denied;

  const page = await getTenantPrisma().page.findFirst({ where: { id: params.pageId } });
  if (!page) return err('Page not found', 404);

  const target = await requirePageUploadTarget(page.id);
  if (!target) return err('Page not found', 404);
  const { uploadCtx, s3Config } = target;

  const formData = await request.formData();
  const file = formData.get('file') as File | null;
  if (!file) return err('No file provided', 400);

  if (!ALLOWED_TYPES.includes(file.type)) {
    return err(`File type not allowed. Allowed types: ${ALLOWED_TYPES.join(', ')}`, 400);
  }

  if (file.size > MAX_FILE_SIZE) {
    return err(`File too large. Maximum size: ${MAX_FILE_SIZE / 1024 / 1024}MB`, 400);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const folder = `pages/${params.pageId}/assets`;
  const key = await uploadToS3(buffer, file.name, file.type, folder, s3Config);
  const fullUrl = buildUrlFromContext(key, uploadCtx);
  recordPageContentChange(page, `Uploaded ${file.name} to page "${page.name}"`, { field: 'assetUploaded', before: null, after: fullUrl });

  return new Response(JSON.stringify({ data: [fullUrl] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
