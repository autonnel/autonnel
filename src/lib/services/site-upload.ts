import { StorageNotConfiguredError, buildStaticUrl, type SiteS3Config } from '@/lib/s3';
import {
  getStorageContext,
  getStorageContextByPage,
  type StorageContext,
} from '@/lib/config/storage';

export interface SiteUploadContext {
  s3Config: SiteS3Config | null;
  staticSubdomain: string | null;
  primaryDomain: string | null;
  staticBase: string;
}

export interface PageUploadTarget {
  uploadCtx: SiteUploadContext;
  s3Config: SiteS3Config;
}

function toLegacy(ctx: StorageContext): SiteUploadContext {
  return {
    s3Config: ctx.s3Config,
    // name preserved on the public API to avoid churning callers.
    staticSubdomain: ctx.staticDomain,
    primaryDomain: ctx.primaryDomain,
    staticBase: ctx.staticBase,
  };
}

export async function getSiteUploadContext(_siteId?: string): Promise<SiteUploadContext | null> {
  const ctx = await getStorageContext();
  return toLegacy(ctx);
}

export async function getSiteUploadContextByPage(pageId: string): Promise<SiteUploadContext | null> {
  const ctx = await getStorageContextByPage(pageId);
  return ctx ? toLegacy(ctx) : null;
}

// Null when the page is unknown; throws when the resolved storage is incomplete.
export async function requirePageUploadTarget(pageId: string): Promise<PageUploadTarget | null> {
  const uploadCtx = await getSiteUploadContextByPage(pageId);
  if (!uploadCtx) return null;
  if (!uploadCtx.s3Config) throw new StorageNotConfiguredError();
  return { uploadCtx, s3Config: uploadCtx.s3Config };
}

export function buildUrlFromContext(key: string, ctx: SiteUploadContext): string {
  return buildStaticUrl(key, ctx.staticBase);
}
