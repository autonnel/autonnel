import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Data } from '@puckeditor/core';
import { renderPuckToHtml, renderPuckToHtmlWithIslands } from '@/lib/puck-ssr';

function pageWithImage(image: unknown): Data {
  return {
    content: [{ type: 'ImageBlock', props: { id: 'img-1', image, alt: 'hero' } }],
    root: { props: {} },
  } as unknown as Data;
}

describe('published storefront SSR (real Puck <Render>)', () => {
  it('does not leak the prompt-only placeholder onto the live page', () => {
    const html = renderPuckToHtml(pageWithImage({ url: '', prompt: 'a cat', mediaType: 'image' }));
    expect(html).not.toContain('data:image/svg+xml');
  });

  it('renders a generated image url on the live page', () => {
    const html = renderPuckToHtml(pageWithImage({ url: 'https://cdn.example/x.jpg', prompt: 'a cat', mediaType: 'image' }));
    expect(html).toContain('https://cdn.example/x.jpg');
  });
});

describe('product selector SSR on checkout pages', () => {
  const page = {
    content: [{
      type: 'VariantSelector',
      props: { id: 'vs-1', selectedItems: { currency: 'USD', items: [{ id: 'v1', productId: 'p1', productName: 'Serum', price: 31, quantity: 1 }] } },
    }],
    root: { props: { currency: 'EUR' } },
  } as unknown as Data;

  it('renders the loading state in island markup instead of the stored price', () => {
    const html = renderPuckToHtmlWithIslands(page);
    expect(html).toContain('Loading prices...');
    expect(html).not.toContain('31.00');
  });

  it('keeps the stored price in island markup rendered without live pricing', () => {
    const html = renderPuckToHtmlWithIslands(page, undefined, { livePricing: false });
    expect(html).toContain('31.00');
    expect(html).not.toContain('Loading prices...');
  });

  it('keeps the stored price on statically rendered pages', () => {
    expect(renderPuckToHtml(page)).toContain('31.00');
  });
});

describe('page metadata', () => {
  async function loadWithProbe() {
    const { puckConfig } = await import('./config');
    const probe = { ...puckConfig.components.NoticeBar, render: (p: any) => `<i>${p.puck.metadata.pageId ?? 'none'}</i>` };
    const cfg = { ...puckConfig, components: { ...puckConfig.components, NoticeBar: probe } };
    vi.resetModules();
    vi.doMock('./config', () => ({ puckConfig: cfg }));
    return import('@/lib/puck-ssr');
  }
  const data = { root: { props: {} }, content: [{ type: 'NoticeBar', props: { id: 'n1' } }] } as any;

  afterEach(() => {
    vi.doUnmock('./config');
    vi.resetModules();
  });

  it('exposes metadata.pageId to components through puck.metadata', async () => {
    const mod = await loadWithProbe();
    expect(mod.renderPuckToHtml(data, undefined, { pageId: 'pg_1' })).toContain('pg_1');
    expect(mod.renderPuckToHtml(data)).toContain('none');
  });

  it('keeps metadata.pageId in serialized island props', async () => {
    const { INTERACTIVE_COMPONENTS } = await import('./interactive-components');
    const { puckConfig } = await import('./config');
    const name = [...INTERACTIVE_COMPONENTS].find((n) => n in puckConfig.components)!;
    const cfg = {
      ...puckConfig,
      components: { ...puckConfig.components, [name]: { ...puckConfig.components[name], render: () => 'x' } },
    };
    vi.resetModules();
    vi.doMock('./config', () => ({ puckConfig: cfg }));
    const mod = await import('@/lib/puck-ssr');
    const page = { root: { props: {} }, content: [{ type: name, props: { id: 'i1' } }] } as any;
    const html = mod.renderPuckToHtmlWithIslands(page, undefined, { metadata: { pageId: 'pg_2' } });
    const props = JSON.parse(/data-island-props[^>]*>([^<]*)</.exec(html)![1].replace(/&quot;/g, '"'));
    expect(props.puck.metadata.pageId).toBe('pg_2');
  });
});
