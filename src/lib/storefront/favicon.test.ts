import { describe, it, expect } from 'vitest';
import { buildFaviconHtml } from './favicon';

describe('buildFaviconHtml', () => {
  it('renders icon and apple-touch-icon links from one URL', () => {
    expect(buildFaviconHtml('https://cdn.example.com/f.png')).toBe(
      '<link rel="icon" href="https://cdn.example.com/f.png"><link rel="apple-touch-icon" href="https://cdn.example.com/f.png">',
    );
  });

  it('renders nothing without a favicon and escapes attribute breakouts', () => {
    expect(buildFaviconHtml(null)).toBe('');
    expect(buildFaviconHtml('https://x.com/a"><script>')).not.toContain('"><script>');
  });
});
