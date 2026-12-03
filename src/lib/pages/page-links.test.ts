import { describe, expect, it } from 'vitest';
import { diffLinkUrls, documentHrefs, extractPageLinks, htmlHrefs, PAGE_LINKS_MAX } from './page-links';

const puck = {
  root: { props: { title: 'Home', ctaUrl: '/root-cta' } },
  content: [
    { type: 'Hero', props: { id: 'h1', title: 'Hi', buttonUrl: '/checkout', imageUrl: '/img/hero.png' } },
    {
      type: 'Columns',
      props: {
        id: 'c1',
        items: [
          { type: 'Button', props: { id: 'b1', href: 'https://partner.example/offer?x=1#top', label: 'Go' } },
          { type: 'Link', props: { id: 'l1', link: { href: 'next' } } },
        ],
      },
    },
    { type: 'Footer', props: { id: 'f1', termsLink: '/terms', supportHref: 'mailto:help@shop.example', phoneLink: 'tel:123', anchorUrl: '#faq' } },
    { type: 'Image', props: { id: 'i1', image: { url: 'https://cdn.example/a.jpg' }, logoUrl: 'https://cdn.example/logo' } },
    { type: 'Text', props: { id: 't1', text: 'Visit /not-a-link', url: 'Buy now today' } },
    { type: 'CustomHtml', props: { id: 'x1', html: '<a href="/from-html">x</a>' } },
  ],
  zones: { 'c1:left': [{ type: 'Button', props: { id: 'b2', href: '/zone-link' } }] },
};

describe('documentHrefs', () => {
  it('walks every prop, nested items and zones, for href-like keys', () => {
    const found = documentHrefs(puck);
    expect(found.map((f) => f.href).sort()).toEqual(
      ['/checkout', '/from-html', '/root-cta', '/terms', '/zone-link', 'https://partner.example/offer?x=1#top', 'next', 'mailto:help@shop.example', 'tel:123', '#faq'].sort(),
    );
    expect(found.find((f) => f.href === '/checkout')?.source).toBe('Hero.buttonUrl');
    expect(found.find((f) => f.href === 'next')?.source).toBe('Link.link.href');
    expect(found.find((f) => f.href === '/root-cta')?.source).toBe('root.ctaUrl');
  });

  it('ignores media props and values that are not URLs', () => {
    const hrefs = documentHrefs(puck).map((f) => f.href);
    expect(hrefs).not.toContain('/img/hero.png');
    expect(hrefs).not.toContain('https://cdn.example/a.jpg');
    expect(hrefs).not.toContain('https://cdn.example/logo');
    expect(hrefs).not.toContain('Buy now today');
  });

  it('tolerates junk documents', () => {
    expect(documentHrefs(null)).toEqual([]);
    expect(documentHrefs('x')).toEqual([]);
    const cyclic: Record<string, unknown> = { href: '/a' };
    cyclic.self = cyclic;
    expect(documentHrefs(cyclic).map((f) => f.href)).toEqual(['/a']);
  });
});

describe('documentHrefs in text props', () => {
  it('reads anchors and forms in rich-text and text props, and markdown links', () => {
    const doc = {
      content: [
        { type: 'RichTextBlock', props: { id: 'r1', content: '<p>Limited stock, <a href="/offer">click here to claim</a>.</p>' } },
        { type: 'Faq', props: { id: 'q1', items: [{ question: 'Where?', answer: 'See [our policy](/policy) or <form action="/ask"></form>' }] } },
        { type: 'Text', props: { id: 't1', text: 'No links, just a < b and a [bracket] (aside).' } },
      ],
    };
    expect(documentHrefs(doc)).toEqual([
      { href: '/offer', source: 'RichTextBlock.content' },
      { href: '/ask', source: 'Faq.items.answer' },
      { href: '/policy', source: 'Faq.items.answer' },
    ]);
  });
});

describe('htmlHrefs', () => {
  it('reads anchors and form actions with any quoting, skipping comments and scripts', () => {
    const html = `
      <a class="btn" href="/buy?v=1&amp;q=2">Buy</a>
      <A HREF='https://other.example/x'>x</A>
      <a href=/bare>bare</a>
      <form method="post" action="/subscribe"></form>
      <form method="post"></form>
      <!-- <a href="/commented">no</a> -->
      <script>document.write('<a href="/scripted">no</a>')</script>
      <link href="/style.css" rel="stylesheet">
      <a data-href="/data" name="x">no href</a>`;
    expect(htmlHrefs(html)).toEqual([
      { href: '/buy?v=1&q=2', source: 'html:a' },
      { href: 'https://other.example/x', source: 'html:a' },
      { href: '/bare', source: 'html:a' },
      { href: '/subscribe', source: 'html:form' },
    ]);
  });
});

describe('extractPageLinks', () => {
  const base = { pageUrl: 'https://shop.example/lp', internalHosts: ['shop.example', 'pay.example'] };

  it('resolves against the page URL, classifies, drops mailto/tel/# and dedupes', () => {
    const { links, truncated } = extractPageLinks({
      ...base,
      editorType: 'PUCK',
      publishedData: puck,
      htmlContent: null,
      nextSteps: [{ url: 'https://pay.example/checkout', source: 'funnel:f1' }],
    });
    expect(truncated).toBe(false);
    expect(links[0]).toEqual({ url: 'https://pay.example/checkout', kind: 'next_step', source: 'funnel:f1' });
    const byUrl = Object.fromEntries(links.map((l) => [l.url, l]));
    expect(byUrl['https://shop.example/checkout']).toEqual({ url: 'https://shop.example/checkout', kind: 'internal', source: 'Hero.buttonUrl' });
    expect(byUrl['https://shop.example/next']?.kind).toBe('internal');
    expect(byUrl['https://partner.example/offer?x=1']).toEqual({ url: 'https://partner.example/offer?x=1', kind: 'external', source: 'Button.href' });
    expect(byUrl['https://shop.example/from-html']?.source).toBe('CustomHtml.html');
    expect(links.some((l) => /^(mailto|tel):|#/.test(l.url))).toBe(false);
    expect(new Set(links.map((l) => l.url)).size).toBe(links.length);
  });

  it('keeps the next-step kind when a document link points at the same URL', () => {
    const { links } = extractPageLinks({
      ...base,
      editorType: 'PUCK',
      publishedData: { content: [{ type: 'Button', props: { href: 'https://pay.example/checkout' } }] },
      htmlContent: null,
      nextSteps: [{ url: 'https://pay.example/checkout', source: 'funnel:f1' }],
    });
    expect(links).toEqual([{ url: 'https://pay.example/checkout', kind: 'next_step', source: 'funnel:f1' }]);
  });

  it('parses htmlContent for HTML pages', () => {
    const { links } = extractPageLinks({
      ...base,
      editorType: 'HTML',
      publishedData: { href: '/ignored-for-html' },
      htmlContent: '<a href="/a">a</a><a href="javascript:void(0)">x</a><a href="//cdn.other.example/p">p</a>',
      nextSteps: [],
    });
    expect(links).toEqual([
      { url: 'https://shop.example/a', kind: 'internal', source: 'html:a' },
      { url: 'https://cdn.other.example/p', kind: 'external', source: 'html:a' },
    ]);
  });

  it('keeps relative links as paths when the page has no domain', () => {
    const { links } = extractPageLinks({
      pageUrl: null,
      internalHosts: [],
      editorType: 'HTML',
      publishedData: null,
      htmlContent: '<a href="/a?b=1#c">a</a><a href="https://x.example/">x</a>',
      nextSteps: [],
    });
    expect(links).toEqual([
      { url: '/a?b=1', kind: 'internal', source: 'html:a' },
      { url: 'https://x.example/', kind: 'external', source: 'html:a' },
    ]);
  });

  it(`caps at ${PAGE_LINKS_MAX} links`, () => {
    const html = Array.from({ length: PAGE_LINKS_MAX + 50 }, (_, i) => `<a href="/p${i}">x</a>`).join('');
    const { links, truncated } = extractPageLinks({ ...base, editorType: 'HTML', publishedData: null, htmlContent: html, nextSteps: [] });
    expect(links).toHaveLength(PAGE_LINKS_MAX);
    expect(truncated).toBe(true);
  });
});

describe('diffLinkUrls', () => {
  it('lists added and removed URLs, sorted', () => {
    expect(diffLinkUrls(['https://a/x', 'https://a/y'], ['https://a/y', 'https://a/z', 'https://a/w'])).toEqual({
      added: ['https://a/w', 'https://a/z'],
      removed: ['https://a/x'],
    });
    expect(diffLinkUrls(['https://a/x'], ['https://a/x'])).toEqual({ added: [], removed: [] });
  });
});
