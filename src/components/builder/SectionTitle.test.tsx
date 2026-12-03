import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SectionTitle } from './SectionTitle';

describe('SectionTitle', () => {
  it('renders no check mark by default', () => {
    const html = renderToStaticMarkup(<SectionTitle title="Step 1" />);
    expect(html).not.toContain('<svg');
    expect(html).toContain('Step 1');
  });

  it('renders a dark check box before the title when check is on', () => {
    const html = renderToStaticMarkup(<SectionTitle title="Step 1" check />);
    expect(html).toMatch(/background:#1e3a5f.*<svg.*<\/span><span>Step 1<\/span>/);
  });
});
