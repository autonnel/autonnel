import { FilterXSS, type IWhiteList } from 'xss';

// Components render formatting only. Scripts belong in page settings (headContent / bodyScripts),
// so markup coming from editor or API data is reduced to this allowlist before it reaches the page.
const COMMON = ['class', 'style', 'id', 'title', 'dir', 'lang'];

const TAGS: IWhiteList = Object.fromEntries(
  [
    'p', 'div', 'span', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
    'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'figure', 'figcaption',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  ].map((tag) => [tag, COMMON]),
);
TAGS.a = [...COMMON, 'href', 'target', 'rel'];
TAGS.img = [...COMMON, 'src', 'alt', 'width', 'height', 'loading'];
TAGS.font = [...COMMON, 'color', 'size', 'face'];
TAGS.td = [...COMMON, 'colspan', 'rowspan', 'align'];
TAGS.th = [...COMMON, 'colspan', 'rowspan', 'align', 'scope'];
for (const tag of ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']) TAGS[tag] = [...COMMON, 'align'];

const filter = new FilterXSS({
  whiteList: TAGS,
  stripIgnoreTag: true,
  stripIgnoreTagBody: ['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed'],
  allowCommentTag: false,
  // Inline styles carry the editor's colors and sizes; the default value check still drops
  // expression() and javascript: inside them.
  css: false,
});

export function sanitizeRichHtml(html: string): string {
  return html ? filter.process(html) : '';
}

const SCRIPT_MARKUP = /<\s*script\b|<[^>]*\son[a-z]+\s*=|(?:href|src)\s*=\s*["']?\s*javascript:/i;

export function containsScriptMarkup(value: string): boolean {
  return SCRIPT_MARKUP.test(value);
}
