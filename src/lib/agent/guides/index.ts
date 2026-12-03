import { createLogger } from '@/lib/logger';
import { getPluginAgentGuides } from '@/lib/plugins/registry';
import type { GuideEntry } from '../memory/index-builder';

export const GUIDE_MAX_BYTES = 6 * 1024;

export const CORE_GUIDE_KEYS = [
  'overview',
  'funnels-and-steps',
  'pages-and-domains',
  'checkout-and-payments',
  'upsells',
  'ab-tests',
  'analytics-metrics',
  'ads-and-attribution',
  'watches-and-goals',
  'orders-and-fulfillment',
  'permissions',
] as const;

const log = createLogger('agent:guides');
const warned = new Set<string>();

const FILES = import.meta.glob('./*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const FRONTMATTER = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/;

export function parseGuide(key: string, raw: string): GuideEntry {
  const match = FRONTMATTER.exec(raw);
  if (!match) throw new Error(`Guide ${key} has no frontmatter`);
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { key, title: fields.title ?? key, summary: fields.summary ?? '', body: match[2]!.trim() };
}

let core: GuideEntry[] | undefined;

export function coreGuides(): GuideEntry[] {
  return (core ??= CORE_GUIDE_KEYS.flatMap((key) => {
    const raw = FILES[`./${key}.md`];
    return raw ? [parseGuide(key, raw)] : [];
  }));
}

export function pluginGuideKey(pluginName: string, key: string): string {
  const slug = pluginName
    .replace(/^@[^/]+\//, '')
    .replace(/^plugin-/, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .toLowerCase();
  return `${slug}/${key}`;
}

export function listGuides(): GuideEntry[] {
  const guides = [...coreGuides()];
  const keys = new Set(guides.map((g) => g.key));
  for (const { pluginName, guide } of getPluginAgentGuides()) {
    const key = pluginGuideKey(pluginName, guide.key);
    if (keys.has(key)) {
      if (!warned.has(key)) {
        warned.add(key);
        log.warn('plugin guide skipped: key already used', { guide: key, plugin: pluginName });
      }
      continue;
    }
    keys.add(key);
    guides.push({ key, title: guide.title, summary: guide.summary, body: guide.body });
  }
  return guides;
}

export function getGuide(key: string): GuideEntry | null {
  return listGuides().find((g) => g.key === key) ?? null;
}
