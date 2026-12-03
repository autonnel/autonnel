import { describe, it, expect, vi } from 'vitest';
import { getAuditActor, getAuditDefer, tryGetTenantId } from '@/lib/tenant/context';

const seen = vi.hoisted(() => ({ actor: null as unknown, tenant: 'unset' as string | undefined, written: false }));

vi.mock('./page-lock-cli.js', () => ({
  runPagesUnlock: vi.fn(async () => {
    seen.actor = getAuditActor();
    seen.tenant = tryGetTenantId();
    getAuditDefer()?.(new Promise<void>((resolve) => setTimeout(() => {
      seen.written = true;
      resolve();
    }, 5)));
  }),
  runTotpReset: vi.fn(),
}));

import { runCli } from './index';

describe('runCli audit actor', () => {
  it('runs commands as the cli actor without scoping them to a tenant', async () => {
    await runCli(['node', 'autonnel', 'pages:unlock', '--all']);
    expect(seen.actor).toEqual({ kind: 'cli' });
    expect(seen.tenant).toBeUndefined();
    expect(seen.written).toBe(true);
  });
});
