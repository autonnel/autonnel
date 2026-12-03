import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

// The Worker entry imports scheduled-tick, and the Cloudflare build runs that entry in a dev runner
// that cannot load plugin assets; the tool registry (builder, templates) must stay out of its static graph.
describe('scheduled-tick import graph', () => {
  it('loads the watch sweep lazily', () => {
    const source = readFileSync(join(__dirname, 'scheduled-tick.ts'), 'utf8');
    const staticImports = [...source.matchAll(/^import[^;]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(staticImports).not.toContain('./run-agent-watches');
    expect(source).toMatch(/await import\(["']\.\/run-agent-watches["']\)/);
    expect(staticImports).not.toContain('./event-watch-dispatch');
    expect(staticImports.some((p) => p!.includes('agent/goals') || p!.includes('agent/watches') || p!.includes('agent/tools'))).toBe(false);
    expect(source).toMatch(/runAgentWatchesTick\(/);
  });

  it('keeps the watch runner out of the audit recorder and the event dispatcher', () => {
    const imports = (file: string) =>
      [...readFileSync(join(__dirname, file), 'utf8').matchAll(/^import[^;]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const record = imports('../lib/audit/record.ts');
    expect(record.some((p) => p!.includes('composition') || p!.includes('agent/watches'))).toBe(false);
    const dispatch = imports('event-watch-dispatch.ts');
    expect(dispatch).not.toContain('./run-agent-watches');
    expect(dispatch.some((p) => p!.includes('agent/tools') || p!.includes('watches/runner'))).toBe(false);
  });
});
