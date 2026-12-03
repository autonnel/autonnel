import type { APIRoute } from 'astro';
import { featureDenial } from '@/lib/api/feature-denial';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import {
  enqueueMediaGeneration, readMediaJob, isMediaModelConfigured, type MediaKind,
} from '@/composition/make-media-generation';

interface GenerateBody {
  type?: string;
  prompt?: string;
  aspectRatio?: string;
  inputImage?: string;
  modelName?: string;
  duration?: number;
  pageId?: string;
}

export const POST: APIRoute = async (ctx) => {
  const denied = featureDenial('SETTINGS_LLM');
  if (denied) return denied;
  const body = (await ctx.request.json()) as GenerateBody;
  if (!body.prompt?.trim()) {
    return new Response(JSON.stringify({ error: 'prompt required' }), { status: 400 });
  }
  const pageId = typeof body.pageId === 'string' && body.pageId ? body.pageId : undefined;
  if (pageId) {
    const pageDenied = featureDenial('PAGES');
    if (pageDenied) return pageDenied;
    const page = await getTenantPrisma().page.findFirst({ where: { id: pageId }, select: { id: true } });
    if (!page) return new Response(JSON.stringify({ error: 'page_not_found' }), { status: 404 });
  }
  const type: MediaKind = body.type === 'video' ? 'video' : 'image';
  if (!(await isMediaModelConfigured(type, body.modelName))) {
    return new Response(
      JSON.stringify({ error: 'model_unavailable', message: `no ${type} model configured in Settings → LLM` }),
      { status: 422 },
    );
  }
  const { id } = await enqueueMediaGeneration(ctx.locals, {
    type,
    prompt: body.prompt.trim(),
    aspectRatio: body.aspectRatio,
    inputImage: body.inputImage,
    modelName: body.modelName,
    duration: body.duration,
    pageId,
  });
  return new Response(JSON.stringify({ id }), { status: 200, headers: { 'content-type': 'application/json' } });
};

export const GET: APIRoute = async (ctx) => {
  const id = new URL(ctx.request.url).searchParams.get('id');
  if (!id) return new Response(JSON.stringify({ error: 'id required' }), { status: 400 });
  const view = await readMediaJob(id);
  if (!view) return new Response(JSON.stringify({ status: 'ERROR', error: 'not_found' }), { status: 404 });
  return new Response(JSON.stringify(view), { status: 200, headers: { 'content-type': 'application/json' } });
};
