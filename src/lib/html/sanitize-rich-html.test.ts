import { describe, it, expect } from 'vitest';
import { containsScriptMarkup, sanitizeRichHtml } from './sanitize-rich-html';

describe('sanitizeRichHtml', () => {
  it('keeps the formatting the editor and templates produce', () => {
    const html = '<h2 style="color:#111">Title</h2><p class="lead" style="text-align:center"><strong>Bold</strong> <em>it</em> <font color="#ff0000">red</font><br><a href="https://x.test/a?b=1" target="_blank" rel="noopener">link</a> <a href="/terms">terms</a> <a href="mailto:a@b.c">mail</a></p><ul><li>one</li></ul><small>note</small>';
    expect(sanitizeRichHtml(html)).toBe(html);
  });

  it('drops script and style elements together with their bodies', () => {
    expect(sanitizeRichHtml('<p>a</p><script>alert(1)</script><style>p{}</style><p>b</p>')).toBe('<p>a</p><p>b</p>');
    expect(sanitizeRichHtml('<SCRIPT src="https://evil.test/x.js"></SCRIPT>ok')).toBe('ok');
  });

  it('drops event handler attributes and javascript: urls', () => {
    expect(sanitizeRichHtml('<img src="/media/a.png" onerror="alert(1)">')).toBe('<img src="/media/a.png">');
    expect(sanitizeRichHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a href>x</a>');
    expect(sanitizeRichHtml('<a href=" JaVaScRiPt:alert(1)">x</a>')).toBe('<a href>x</a>');
    expect(sanitizeRichHtml('<p style="background:url(javascript:alert(1))">x</p>')).toBe('<p style>x</p>');
  });

  it('drops embedding and form elements', () => {
    expect(sanitizeRichHtml('<iframe src="https://x.test"></iframe><button onclick="x()">b</button><select><option>1</option></select>t'))
      .toBe('b1t');
  });
});

describe('containsScriptMarkup', () => {
  it('flags scripts, inline handlers and javascript: links', () => {
    expect(containsScriptMarkup('<script>(function(){})()</script>')).toBe(true);
    expect(containsScriptMarkup('<img src=x onerror=alert(1)>')).toBe(true);
    expect(containsScriptMarkup('<a href="javascript:void(0)">x</a>')).toBe(true);
  });

  it('ignores ordinary rich text', () => {
    expect(containsScriptMarkup('<p>Add-on=yes, javascript is fun, <a href="https://x.test">x</a></p>')).toBe(false);
  });
});
