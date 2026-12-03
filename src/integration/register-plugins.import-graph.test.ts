import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const root = join(__dirname, '..');
const importsOf = (source: string) => [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);

// register-plugins runs inside the Astro integration at build time, where composition modules
// (and the virtual builder module behind them) cannot load.
describe('register-plugins import graph', () => {
  it('does not import @/composition directly or through src/lib/plugins', () => {
    const entry = readFileSync(join(root, 'integration/register-plugins.ts'), 'utf8');
    const specs = importsOf(entry);
    expect(specs.filter((s) => s.startsWith('@/composition'))).toEqual([]);
    for (const spec of specs.filter((s) => s.startsWith('@/lib/plugins/'))) {
      const file = join(root, spec.replace('@/', ''));
      const text = readFileSync(`${file}.ts`, 'utf8');
      expect(importsOf(text).filter((s) => s.startsWith('@/composition')), spec).toEqual([]);
    }
  });
});
