import type { Config, Data } from '@puckeditor/core';
import { sanitizeRichHtml } from '@/lib/html/sanitize-rich-html';

type Item = { type: string; props?: Record<string, unknown> };
type Fields = Record<string, any>;

// Puck renders richtext props through a lazy TipTap renderer whose Suspense fallback injects the
// raw stored HTML, and static SSR always emits that fallback. Every richtext value is therefore
// reduced to formatting here, before <Render>, so stored scripts and inline handlers never reach
// a page. Custom code belongs in page settings (headContent / bodyScripts).
function sanitizeValue(field: any, value: unknown, config: Config): unknown {
  if (!field || value === null || value === undefined) return value;
  switch (field.type) {
    case 'richtext':
      return typeof value === 'string' ? sanitizeRichHtml(value) : value;
    case 'slot':
      return Array.isArray(value) ? value.map((item) => sanitizeItem(item as Item, config)) : value;
    case 'array':
      return Array.isArray(value) && field.arrayFields
        ? value.map((entry) => sanitizeProps(field.arrayFields, entry, config))
        : value;
    case 'object':
      return field.objectFields ? sanitizeProps(field.objectFields, value, config) : value;
    default:
      return value;
  }
}

function sanitizeProps(fields: Fields | undefined, props: unknown, config: Config): any {
  if (!fields || !props || typeof props !== 'object' || Array.isArray(props)) return props;
  let next: Record<string, unknown> | null = null;
  for (const [name, field] of Object.entries(fields)) {
    const current = (props as Record<string, unknown>)[name];
    const cleaned = sanitizeValue(field, current, config);
    if (cleaned !== current) {
      next ??= { ...(props as Record<string, unknown>) };
      next[name] = cleaned;
    }
  }
  return next ?? props;
}

function sanitizeItem(item: Item, config: Config): Item {
  const fields = (config.components as Record<string, any>)[item?.type]?.fields as Fields | undefined;
  const props = sanitizeProps(fields, item?.props, config);
  return props === item?.props ? item : { ...item, props };
}

export function sanitizeRichtextProps(data: Data, config: Config): Data {
  if (!data) return data;
  const d = data as any;
  const zones = d.zones && typeof d.zones === 'object'
    ? Object.fromEntries(Object.entries(d.zones).map(([key, items]) => [
        key,
        Array.isArray(items) ? items.map((item) => sanitizeItem(item as Item, config)) : items,
      ]))
    : d.zones;
  return {
    ...d,
    root: d.root ? { ...d.root, props: sanitizeProps((config.root as any)?.fields, d.root.props, config) } : d.root,
    content: Array.isArray(d.content) ? d.content.map((item: Item) => sanitizeItem(item, config)) : d.content,
    ...(zones !== undefined ? { zones } : {}),
  } as Data;
}
