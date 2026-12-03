import { vi, describe, it, expect } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('page lock surface', () => {
  it('is never reachable from the external API or MCP tools', () => {
    const external = [...files('src/pages/api/v1.1'), ...files('src/composition/mcp')];
    const hits = external.filter((f) => /lockPage|unlockPage|enrollTotp|replaceTotp|page-lock-service|user-totp/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
