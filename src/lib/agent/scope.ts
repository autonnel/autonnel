import { getCurrentPrincipal, getCurrentTenantId, runWithContext } from '@/lib/tenant/context';
import { disposeRequestDb, getRequestDb, runWithRequestDb } from '@/lib/db';

export type RunScoped = <T>(fn: () => Promise<T>) => Promise<T>;

// Tool calls run inside the stream, after the worker's fetch handler has returned and disposed the
// request database client. Capture the tenant inside the request and give each tool call its own
// tenant scope and short-lived client.
export async function captureRequestScope(): Promise<RunScoped> {
  const store = { tenantId: getCurrentTenantId(), principal: getCurrentPrincipal() };
  // Node reuses one module client; only Workers opens one per request.
  const perRequestDb = getRequestDb() !== undefined;
  return <T>(fn: () => Promise<T>) => runWithContext(store, () => (perRequestDb
    ? runWithRequestDb(async () => {
      try {
        return await fn();
      } finally {
        await disposeRequestDb();
      }
    })
    : fn()));
}
