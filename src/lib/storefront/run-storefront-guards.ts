import { getStorefrontGuards } from '@/lib/plugins/registry';
import { makePluginRuntime } from '@/composition/plugin-runtime';
import { createLogger } from '@/lib/logger';
import { requestHost } from '@/lib/branding/domain-identity';
import type { ProbeSide } from '@/lib/agent/probe/signature';
import { getStorefrontPageDataById, type StorefrontPageData } from './storefront-data.service';

const logger = createLogger('StorefrontGuard');

const NO_STORE = 'no-store, no-cache, must-revalidate, proxy-revalidate';

type Locals = Parameters<typeof makePluginRuntime>[1];

export interface RunStorefrontGuardsInput {
  request: Request;
  url: URL;
  pageData: StorefrontPageData;
  pageSlug: string;
  funnelIdFromQuery: string | null;
  trackingId: string;
  isPreview: boolean;
  // Set only for a request carrying a valid agent probe signature.
  probe?: { side: ProbeSide } | null;
  locals?: Locals;
}

export type StorefrontGuardOutcome =
  | { kind: 'pass' }
  | { kind: 'page'; pageData: StorefrontPageData }
  | { kind: 'response'; response: Response };

export async function runStorefrontGuards(input: RunStorefrontGuardsInput): Promise<StorefrontGuardOutcome> {
  for (const { pluginName, handle } of getStorefrontGuards()) {
    let result;
    try {
      result = await handle(
        {
          request: input.request,
          url: input.url,
          host: input.url.host,
          path: `/${input.pageSlug.replace(/^\/+/, '')}`,
          pageId: input.pageData.page.id,
          pageSlug: input.pageSlug,
          trackingId: input.trackingId,
          isPreview: input.isPreview,
          probe: input.probe ?? null,
          cf: (input.locals as { requestCf?: Record<string, unknown> | null } | undefined)?.requestCf ?? null,
        },
        makePluginRuntime(pluginName, input.locals),
      );
    } catch (error) {
      logger.error('storefront guard failed, letting the request through', { plugin: pluginName, error });
      continue;
    }
    if (!result) continue;

    if (result.kind === 'redirect') {
      return {
        kind: 'response',
        response: new Response(null, {
          status: result.status ?? 302,
          headers: { Location: result.url, 'Cache-Control': NO_STORE, 'Referrer-Policy': 'no-referrer-when-downgrade' },
        }),
      };
    }
    if (result.kind === 'html') {
      return {
        kind: 'response',
        response: new Response(result.html, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': NO_STORE },
        }),
      };
    }

    const target = await resolvePublishedPage(result.pageId, input);
    if (target) return { kind: 'page', pageData: target };
    logger.warn('storefront guard target page is missing or unpublished, letting the request through', {
      plugin: pluginName,
      pageId: result.pageId,
    });
  }
  return { kind: 'pass' };
}

async function resolvePublishedPage(pageId: string, input: RunStorefrontGuardsInput): Promise<StorefrontPageData | null> {
  if (pageId === input.pageData.page.id) return null;
  return getStorefrontPageDataById(requestHost(input.request), pageId, input.funnelIdFromQuery);
}
