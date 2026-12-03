import { describe, expect, it } from 'vitest';
import type { Data } from '@puckeditor/core';
import { renderPuckToHtml, renderPuckToHtmlWithIslands } from '@/lib/puck-ssr';

const injected =
  '<p>Hello <strong>buyer</strong> <a href="https://x.test">site</a></p><script>window.__pwned=1</script><img src="/a.png" onerror="window.__pwned=2">';

const page = {
  root: { props: {} },
  content: [
    { type: 'RichTextBlock', props: { id: 'rt-top', content: injected } },
    {
      type: 'ColumnLayout',
      props: { id: 'cols', left: [{ type: 'RichTextBlock', props: { id: 'rt-nested', content: injected } }], right: [] },
    },
  ],
} as unknown as Data;

describe('storefront SSR never emits scripts stored in component rich text', () => {
  for (const [name, render] of [
    ['renderPuckToHtml', () => renderPuckToHtml(page)],
    ['renderPuckToHtmlWithIslands', () => renderPuckToHtmlWithIslands(page)],
  ] as const) {
    it(name, () => {
      const html = render();
      expect(html.match(/Hello <strong>buyer<\/strong>/g)?.length).toBe(2);
      expect(html).toContain('href="https://x.test"');
      expect(html).not.toContain('__pwned');
      expect(html).not.toContain('onerror');
    });
  }
});
