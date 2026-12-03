import type { APIRoute } from 'astro';
import { ForbiddenError, requireFeature } from '@/modules/identity/application/principal-resolution';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { makeSiteConfig } from '@/composition/make-site-config';
import { DomainFileError } from '@/modules/site-config/domain/domain-file';

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
}

export const GET: APIRoute = async ({ params }) => {
  try {
    requireFeature(toFeatureKey('SETTINGS_DOMAINS'));
    const config = makeSiteConfig();
    if (!(await config.domains.list()).some((d) => d.id === params.id)) return jsonError('Domain not found', 404);
    const meta = await config.files.get(String(params.id), String(params.fileId));
    const { content } = await config.files.read(meta.domainId, meta.path);
    const name = meta.path.slice(meta.path.lastIndexOf('/') + 1).replace(/"/g, '');
    return new Response(content as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': meta.contentType,
        'content-disposition': `attachment; filename="${name}"`,
        'content-length': String(content.byteLength),
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) return jsonError('Forbidden', 403);
    if (err instanceof DomainFileError) return jsonError(err.message, err.status);
    throw err;
  }
};
