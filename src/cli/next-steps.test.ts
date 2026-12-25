import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectDeployTargets, renderNextSteps } from './next-steps';

describe('detectDeployTargets', () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('always includes node', () => {
    root = mkdtempSync(join(tmpdir(), 'autonnel-targets-'));
    expect(detectDeployTargets(root)).toEqual(['node']);
  });

  it('detects workers from the wrangler template and docker from compose', () => {
    root = mkdtempSync(join(tmpdir(), 'autonnel-targets-'));
    writeFileSync(join(root, 'wrangler.toml.template'), '');
    writeFileSync(join(root, 'docker-compose.yml'), '');
    expect(detectDeployTargets(root).sort()).toEqual(['docker', 'node', 'workers']);
  });
});

describe('renderNextSteps', () => {
  it('renders node + docker with schema in order, labelling db:push for the non-Docker targets', () => {
    expect(renderNextSteps({ targets: ['node', 'docker'], hasSchema: true, action: 'install' })).toEqual([
      'pnpm install',
      'Node: pnpm db:push (Docker applies the schema through the compose schema service)',
      'Node: pnpm build && pnpm start',
      'Docker: docker compose -f docker-compose.yml -f docker-compose.build.yml up --build',
      'No pnpm on this machine? docker run --rm -v "$PWD":/app -w /app node:22 npx pnpm@10.11.1 install --lockfile-only',
    ]);
  });

  it('labels db:push for Node/Workers when docker is a target too', () => {
    const lines = renderNextSteps({ targets: ['workers', 'docker', 'node'], hasSchema: true, action: 'install' });
    expect(lines[1]).toBe('Node/Workers: pnpm db:push (Docker applies the schema through the compose schema service)');
  });

  it('keeps db:push plain when docker is not a target', () => {
    const lines = renderNextSteps({ targets: ['workers', 'node'], hasSchema: true, action: 'install' });
    expect(lines[1]).toBe('pnpm db:push');
  });

  it('renders workers without schema', () => {
    expect(renderNextSteps({ targets: ['workers', 'node'], hasSchema: false, action: 'install' })).toEqual([
      'pnpm install',
      'Node: pnpm build && pnpm start',
      'Workers: pnpm deploy:cf',
    ]);
  });

  it('warns about leftover tables when a schema plugin is uninstalled', () => {
    const lines = renderNextSteps({ targets: ['node'], hasSchema: true, action: 'uninstall' });
    expect(lines[0]).toBe('pnpm install');
    expect(lines).not.toContain('pnpm db:push');
    expect(lines.some((l) => /^(?:[A-Za-z/]+: )?pnpm db:push/.test(l))).toBe(false);
    expect(lines).toContain("The plugin's database tables were left in place. Drop them manually if you no longer need the data.");
    expect(lines).toContain(
      'Until they are dropped, prisma db push refuses to run because it would delete their data: pnpm db:push fails on Node and Workers, and the Docker compose schema service fails, so the app never starts.',
    );
  });

  it('lists the removed plugin tables after the warning', () => {
    const lines = renderNextSteps({
      targets: ['node', 'docker'],
      hasSchema: true,
      action: 'uninstall',
      removedTables: [{ model: 'CodLead', table: 'cod_leads' }, { model: 'CodNote', table: 'CodNote' }],
    });
    expect(lines.at(-1)).toBe('Tables to drop: cod_leads (model CodLead), CodNote (model CodNote)');
  });

  it('points to the schemaExtension when the tables could not be read', () => {
    const lines = renderNextSteps({ targets: ['node'], hasSchema: true, action: 'uninstall', removedTables: [] });
    expect(lines.at(-1)).toBe("Could not read the table names; see the models in the plugin's schemaExtension.");
  });
});
