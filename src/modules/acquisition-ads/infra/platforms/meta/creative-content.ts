import type { CreativeContent, CreativeFormat } from '../../../application/ports/outbound';

const MAX_BODY_LENGTH = 2000;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function metaCreativeFormat(creative: any): CreativeFormat {
  const spec = creative?.object_story_spec;
  const linkData = spec?.link_data;
  if (creative?.asset_feed_spec) return 'dynamic';
  if (creative?.object_type === 'VIDEO' || creative?.video_id || spec?.video_data) return 'video';
  if (Array.isArray(linkData?.child_attachments) && linkData.child_attachments.length >= 2) return 'carousel';
  if (creative?.image_url || linkData?.picture || creative?.image_hash) return 'image';
  return 'other';
}

export function parseMetaCreative(creative: unknown): CreativeContent {
  const c: any = creative && typeof creative === 'object' ? creative : {};
  const spec = c.object_story_spec;
  const format = metaCreativeFormat(c);
  const thumbnail =
    format === 'image' ? text(c.image_url) ?? text(c.thumbnail_url) : text(c.thumbnail_url) ?? text(c.image_url);
  const body = text(c.body) ?? text(spec?.link_data?.message) ?? text(spec?.video_data?.message);
  return {
    creativeExternalId: c.id == null || c.id === '' ? null : String(c.id),
    format,
    headline: text(c.title) ?? text(spec?.link_data?.name) ?? text(spec?.video_data?.title),
    body: body === null ? null : body.slice(0, MAX_BODY_LENGTH),
    thumbnailSourceUrl: thumbnail,
  };
}
