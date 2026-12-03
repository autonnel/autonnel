import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('PreviewRenderer', () => {
  afterEach(() => {
    vi.doUnmock('./config');
    vi.resetModules();
  });

  it('forwards pageId as Puck metadata', async () => {
    const { puckConfig } = await import('./config');
    const probe = { ...puckConfig.components.NoticeBar, render: (p: any) => `<i>${p.puck.metadata.pageId ?? 'none'}</i>` };
    vi.resetModules();
    vi.doMock('./config', () => ({ puckConfig: { ...puckConfig, components: { ...puckConfig.components, NoticeBar: probe } } }));
    const { PreviewRenderer } = await import('./PreviewRenderer');
    const data = { root: { props: {} }, content: [{ type: 'NoticeBar', props: { id: 'n1' } }] } as any;
    expect(renderToStaticMarkup(createElement(PreviewRenderer, { data, pageId: 'pg_9' }))).toContain('pg_9');
    expect(renderToStaticMarkup(createElement(PreviewRenderer, { data }))).toContain('none');
  });
});
