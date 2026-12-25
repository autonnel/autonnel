import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeExtractedPack } from './pack-sanitize';

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('sanitizeExtractedPack', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'autonnel-sanitize-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writePkg = (pkg: object) => writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));

  it('drops autonnel from peerDependencies and keeps other peers', () => {
    writePkg({ name: 'p', peerDependencies: { autonnel: '>=1.6.0', react: '^19' }, engines: { autonnel: '>=1.6.0' } });
    const notes = sanitizeExtractedPack(dir);
    const pkg = readJson(join(dir, 'package.json'));
    expect(pkg.peerDependencies).toEqual({ react: '^19' });
    expect(pkg.engines).toEqual({ autonnel: '>=1.6.0' });
    expect(notes.length).toBeGreaterThan(0);
  });

  it('deletes peerDependencies when autonnel was the only peer, and cleans devDependencies', () => {
    writePkg({
      name: 'p',
      peerDependencies: { autonnel: '>=1.6.0' },
      devDependencies: { autonnel: 'link:../../../autonnel', '@autonnel/shared': 'link:../shared', '@types/node': '^26' },
    });
    sanitizeExtractedPack(dir);
    const pkg = readJson(join(dir, 'package.json'));
    expect(pkg).not.toHaveProperty('peerDependencies');
    expect(pkg.devDependencies).toEqual({ '@types/node': '^26' });
  });

  it('drops autonnel from dependencies whatever its spec, keeping other dependencies', () => {
    writePkg({ name: 'p', dependencies: { autonnel: 'file:../autonnel', zod: '^3' } });
    const notes = sanitizeExtractedPack(dir);
    expect(readJson(join(dir, 'package.json')).dependencies).toEqual({ zod: '^3' });
    expect(notes.join(' ')).toContain('removed autonnel from dependencies');
  });

  it('leaves a clean package.json byte-identical and returns no notes', () => {
    writePkg({ name: 'p', dependencies: { zod: '^3' } });
    const before = readFileSync(join(dir, 'package.json'), 'utf8');
    expect(sanitizeExtractedPack(dir)).toEqual([]);
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
  });

  it('rewrites a tsconfig whose extends escapes the pack into a self-contained one', () => {
    writePkg({ name: 'p' });
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ extends: '../../tsconfig.base.json', include: ['src'], compilerOptions: { types: ['node'], target: 'ES2020' } }),
    );
    const notes = sanitizeExtractedPack(dir);
    const ts = readJson(join(dir, 'tsconfig.json'));
    expect(ts).not.toHaveProperty('extends');
    expect(ts.include).toEqual(['src']);
    expect(ts.compilerOptions).toEqual({
      types: ['node'],
      target: 'ES2020',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
    });
    expect(notes.some((n) => n.includes('tsconfig.json'))).toBe(true);
  });

  it('adds jsx only when the pack has tsx sources', () => {
    writePkg({ name: 'p' });
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'Panel.tsx'), 'export const P = () => <div />;');
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../base.json' }));
    sanitizeExtractedPack(dir);
    expect(readJson(join(dir, 'tsconfig.json')).compilerOptions.jsx).toBe('react-jsx');
  });

  it('leaves a tsconfig whose extends stays inside the pack untouched', () => {
    writePkg({ name: 'p' });
    const content = JSON.stringify({ extends: './tsconfig.shared.json', include: ['src'] });
    writeFileSync(join(dir, 'tsconfig.json'), content);
    writeFileSync(join(dir, 'tsconfig.shared.json'), '{}');
    expect(sanitizeExtractedPack(dir)).toEqual([]);
    expect(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).toBe(content);
  });
});
