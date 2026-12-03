import { describe, it, expect } from 'vitest';
import { GlobalScript, isScriptPosition } from './global-script';

describe('GlobalScript', () => {
  it('creates with valid input and defaults enabled=true', () => {
    const s = GlobalScript.create({ tenantId: 't1', name: ' GA ', content: '<script></script>', position: 'HEAD', domainId: 'd1' });
    expect(s.name).toBe('GA');
    expect(s.enabled).toBe(true);
    expect(s.order).toBe(0);
  });

  it('rejects blank name or content', () => {
    expect(() => GlobalScript.create({ tenantId: 't1', name: '  ', content: 'x', position: 'HEAD', domainId: 'd1' })).toThrow(/name/);
    expect(() => GlobalScript.create({ tenantId: 't1', name: 'x', content: '  ', position: 'HEAD', domainId: 'd1' })).toThrow(/content/);
  });

  it('rejects invalid position', () => {
    expect(() => GlobalScript.create({ tenantId: 't1', name: 'x', content: 'y', position: 'FOOTER', domainId: 'd1' })).toThrow(/position/);
    expect(isScriptPosition('BODY_END')).toBe(true);
    expect(isScriptPosition('NOPE')).toBe(false);
  });

  it('applies partial edits and validates them', () => {
    const s = GlobalScript.create({ tenantId: 't1', name: 'x', content: 'y', position: 'HEAD', domainId: 'd1' });
    s.applyEdit({ enabled: false, position: 'BODY_END' });
    expect(s.enabled).toBe(false);
    expect(s.position).toBe('BODY_END');
    expect(() => s.applyEdit({ name: '   ' })).toThrow(/name/);
  });
});

describe('GlobalScript domain', () => {
  it('belongs to exactly one domain and renders nowhere else', () => {
    const s = GlobalScript.create({ tenantId: 't', name: 'Pixel', content: '<script></script>', position: 'HEAD', domainId: 'd1' });
    expect(s.domainId).toBe('d1');
    expect(s.rendersOn('d1')).toBe(true);
    expect(s.rendersOn('d2')).toBe(false);
    expect(s.rendersOn(null)).toBe(false);
  });

  it('requires a domain', () => {
    expect(() => GlobalScript.create({ tenantId: 't', name: 'x', content: 'y', position: 'HEAD', domainId: '' })).toThrow(/domain/);
  });

  it('treats a pre-domain script as rendering nowhere', () => {
    const legacy = GlobalScript.rehydrate({ id: 's', tenantId: 't', name: 'x', content: 'y', position: 'HEAD', enabled: true, order: 0, domainId: null });
    expect(legacy.rendersOn('d1')).toBe(false);
  });
});
