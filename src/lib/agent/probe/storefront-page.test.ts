import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, '../../../pages/storefront/[...slug].astro'), 'utf8');

describe('storefront page probe wiring', () => {
  it('reads the probe before any write and hands it to the guards', () => {
    expect(source).toContain('const probe = await readStorefrontProbe(Astro.request, url);');
    expect(source.indexOf('readStorefrontProbe(Astro.request')).toBeLessThan(source.indexOf("Astro.cookies.set('anid'"));
    expect(source).toMatch(/runStorefrontGuards\(\{[^}]*\bprobe,/s);
  });

  it('skips the visitor cookie, attribution, experiment split, step postbacks and tracking for a probe', () => {
    expect(source).toContain('const noTrack = depthMarker !== null || probe !== null;');
    expect(source).toContain("if (effectiveTrackingId && !noTrack) {\n  Astro.cookies.set('anid'");
    expect(source).toContain('if (effectiveTrackingId && hasClickSignal && !noTrack) {');
    expect(source).toMatch(/pageData\.stepIndex === 0 && [^\n]*!noTrack/);
    expect(source).toContain('const stepConversions = effectiveTrackingId && !isPreviewRequest && probe === null');
    expect(source).toContain('noTrack={noTrack}');
    expect(source).toContain('noTrackValue: noTrack,');
    expect(source).not.toContain('depthMarker === null');
  });
});
