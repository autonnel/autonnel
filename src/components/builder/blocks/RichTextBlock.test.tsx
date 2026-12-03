import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichTextBlock } from './RichTextBlock';
import { RichBody } from './RichBody';

describe('rich text components never render custom scripts', () => {
  const injected = '<p>Hello <strong>buyer</strong></p><script>window.__pwned=1</script><img src="/a.png" onerror="alert(1)"><a href="javascript:alert(1)">x</a>';

  it('RichTextBlock keeps formatting and strips scripts, handlers and javascript: links', () => {
    const html = renderToStaticMarkup(<RichTextBlock content={injected} />);
    expect(html).toContain('<p>Hello <strong>buyer</strong></p>');
    expect(html).not.toContain('<script>window.__pwned');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
  });

  it('RichBody sanitizes HTML values', () => {
    const html = renderToStaticMarkup(<RichBody value={injected} />);
    expect(html).toContain('<strong>buyer</strong>');
    expect(html).not.toMatch(/<script|onerror|javascript:/);
  });
});
