// Outgoing links of a page's published content, best effort: href-like props anywhere in a Puck
// document (no component list, so new components are covered), <a href>/<form action> in HTML and
// in rich-text props, and markdown links in text props.
// Links that only page scripts build at runtime are not visible here.

export type PageLinkKind = 'next_step' | 'internal' | 'external';

export interface PageLink {
  url: string;
  kind: PageLinkKind;
  source: string;
}

export interface RawHref {
  href: string;
  source: string;
}

export const PAGE_LINKS_MAX = 200;
const WALK_NODES_MAX = 20_000;
const HREF_MAX = 2048;

const HREF_KEYS = new Set(['href', 'link', 'url', 'buttonUrl', 'ctaUrl']);
const HREF_SUFFIX = /[a-z0-9](Href|Url|URL|Link)$/;
const HTML_KEY = /^html$|[a-z0-9]Html$/;
const MARKUP = /<(a|area|form)\b/i;
const MARKDOWN_LINK = /(?<!!)\[[^\]\n]*\]\(\s*<?([^\s()<>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const MEDIA_WORDS = /image|img|logo|icon|video|poster|avatar|background|thumb|font|media|audio|src/i;
const ASSET_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|webm|mov|m4v|mp3|wav|ogg|woff2?|ttf|otf|css|js)$/i;
const URLISH = /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?|[\w.~%-]+(?:[/?#]|$))/i;

function isHrefKey(key: string): boolean {
  return HREF_KEYS.has(key) || HREF_SUFFIX.test(key);
}

function looksLikeHref(value: string): boolean {
  return value.length > 0 && value.length <= HREF_MAX && !/\s/.test(value) && !value.includes('{{') && URLISH.test(value);
}

function isAsset(value: string): boolean {
  return ASSET_EXT.test(value.split(/[?#]/)[0]);
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

const TAG = /<(a|area|form)\b([^>]*)>/gi;
const ATTR: Record<string, RegExp> = {
  a: /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
  area: /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
  form: /(?:^|\s)action\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
};

export function htmlHrefs(html: string, source?: string): RawHref[] {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');
  const out: RawHref[] = [];
  for (const m of text.matchAll(TAG)) {
    const tag = m[1].toLowerCase();
    const attr = ATTR[tag].exec(m[2]);
    const value = attr ? decodeEntities(attr[1] ?? attr[2] ?? attr[3] ?? '').trim() : '';
    if (value) out.push({ href: value, source: source ?? `html:${tag}` });
  }
  return out;
}

function componentType(value: Record<string, unknown>): string | null {
  return typeof value.type === 'string' && value.props && typeof value.props === 'object' ? value.type : null;
}

export function documentHrefs(document: unknown): RawHref[] {
  const out: RawHref[] = [];
  const seen = new Set<object>();
  let nodes = 0;

  const walk = (value: unknown, owner: string, path: string[]): void => {
    if (!value || typeof value !== 'object' || seen.has(value) || ++nodes > WALK_NODES_MAX) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) walk(item, owner, path);
      return;
    }
    const record = value as Record<string, unknown>;
    const type = componentType(record);
    if (type) {
      walk(record.props, type, []);
      return;
    }
    for (const [key, child] of Object.entries(record)) {
      const childPath = [...path, key];
      if (typeof child === 'string') {
        const source = `${owner}.${childPath.join('.')}`;
        if (HTML_KEY.test(key) || MARKUP.test(child)) out.push(...htmlHrefs(child, source));
        else if (isHrefKey(key)) {
          const href = child.trim();
          if (!childPath.some((p) => MEDIA_WORDS.test(p)) && looksLikeHref(href) && !isAsset(href)) out.push({ href, source });
          continue;
        }
        // Rich text renders markdown when it has no tags.
        for (const m of child.matchAll(MARKDOWN_LINK)) if (looksLikeHref(m[1])) out.push({ href: m[1], source });
      } else {
        walk(child, owner, childPath);
      }
    }
  };

  if (document && typeof document === 'object') {
    const doc = document as Record<string, unknown>;
    const root = doc.root as Record<string, unknown> | undefined;
    if (root && typeof root === 'object' && 'props' in root) {
      walk(root.props, 'root', []);
      walk({ ...doc, root: undefined }, 'document', []);
    } else {
      walk(doc, 'document', []);
    }
  }
  return out;
}

const DROPPED = /^(mailto|tel|sms|javascript|data|about|blob):/i;

function resolveHref(href: string, pageUrl: string | null): string | null {
  if (href.startsWith('#') || DROPPED.test(href)) return null;
  if (pageUrl) {
    try {
      const url = new URL(href, pageUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      url.hash = '';
      return url.toString();
    } catch {
      return null;
    }
  }
  const absolute = href.startsWith('//') ? `https:${href}` : href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(absolute)) {
    try {
      const url = new URL(absolute);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      url.hash = '';
      return url.toString();
    } catch {
      return null;
    }
  }
  const path = absolute.split('#')[0];
  return path ? (path.startsWith('/') ? path : `/${path}`) : null;
}

function kindOf(url: string, internal: Set<string>): PageLinkKind {
  if (url.startsWith('/')) return 'internal';
  try {
    return internal.has(new URL(url).hostname.toLowerCase()) ? 'internal' : 'external';
  } catch {
    return 'external';
  }
}

export interface ExtractPageLinksInput {
  /** The page's URL on its default domain; relative hrefs resolve against it. */
  pageUrl: string | null;
  /** Tenant domains: links to them are internal. */
  internalHosts: string[];
  editorType: string;
  publishedData: unknown;
  htmlContent: string | null;
  nextSteps: Array<{ url: string; source: string }>;
}

export function contentHrefs(input: Pick<ExtractPageLinksInput, 'editorType' | 'publishedData' | 'htmlContent'>): RawHref[] {
  if (input.editorType === 'PUCK') return documentHrefs(input.publishedData);
  return input.htmlContent ? htmlHrefs(input.htmlContent) : [];
}

export function extractPageLinks(input: ExtractPageLinksInput): { links: PageLink[]; truncated: boolean } {
  const internal = new Set(input.internalHosts.map((h) => h.toLowerCase()));
  if (input.pageUrl) {
    try {
      internal.add(new URL(input.pageUrl).hostname.toLowerCase());
    } catch {
      // A malformed page URL only loses the host from the internal set.
    }
  }
  const byUrl = new Map<string, PageLink>();
  let truncated = false;
  const add = (url: string | null, kind: PageLinkKind | null, source: string) => {
    if (!url || byUrl.has(url)) return;
    if (byUrl.size >= PAGE_LINKS_MAX) {
      truncated = true;
      return;
    }
    byUrl.set(url, { url, kind: kind ?? kindOf(url, internal), source });
  };
  for (const step of input.nextSteps) add(resolveHref(step.url, input.pageUrl), 'next_step', step.source);
  for (const raw of contentHrefs(input)) add(resolveHref(raw.href, input.pageUrl), null, raw.source);
  return { links: [...byUrl.values()], truncated };
}

// Resolved URLs of the content links alone, for comparing two published versions.
export function contentLinkUrls(input: Pick<ExtractPageLinksInput, 'pageUrl' | 'editorType' | 'publishedData' | 'htmlContent'>): string[] {
  return extractPageLinks({ ...input, internalHosts: [], nextSteps: [] }).links.map((l) => l.url);
}

export function diffLinkUrls(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const prev = new Set(before);
  const next = new Set(after);
  return {
    added: [...next].filter((u) => !prev.has(u)).sort(),
    removed: [...prev].filter((u) => !next.has(u)).sort(),
  };
}
