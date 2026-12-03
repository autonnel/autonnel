import { TenantContextResolver } from '../domain/services/tenant-context-resolver';
import { runWithContext } from '../infra/als-tenant-context';
import type { Principal } from '../../shared-kernel/principal';
import type { HostTenantResolverPort } from './ports/outbound';
import type { AuthenticationService } from './authentication-service';
import type { ApiAuthenticationService } from './api-authentication-service';

// API keys authenticate only the external surface. Admin routes gate on the ambient principal
// without checking writeAccess, so a key accepted there could act beyond its scope (even mint keys).
export function acceptsApiKey(pathname: string): boolean {
  return pathname === '/api/mcp' || pathname.startsWith('/api/v1.1/');
}

export class TenantContextService {
  private readonly resolver = new TenantContextResolver();

  constructor(
    private readonly sessionAuth: AuthenticationService,
    private readonly apiAuth: ApiAuthenticationService,
    private readonly hostResolver: HostTenantResolverPort,
  ) {}

  async establish<T>(req: Request, fn: () => Promise<T>): Promise<T> {
    const apiPrincipal = acceptsApiKey(new URL(req.url).pathname)
      ? await this.apiAuth.authenticate(req.headers.get('authorization'))
      : null;

    let sessionPrincipal: Principal | null = null;
    let sessionTenantId: string | null = null;
    if (!apiPrincipal) {
      const token = this.readSessionCookie(req);
      if (token) {
        sessionPrincipal = await this.sessionAuth.authenticateSession(token);
        sessionTenantId = sessionPrincipal?.tenantId ?? null;
      }
    }

    const host = req.headers.get('host');
    const hostTenantId = await this.hostResolver.resolveFromHost(host);

    const tenantId = this.resolver.resolve({
      apiKeyTenantId: apiPrincipal?.tenantId ?? null,
      sessionActiveTenantId: sessionTenantId,
      hostTenantId,
    });

    const principal = apiPrincipal ?? sessionPrincipal ?? null;
    return runWithContext({ tenantId, principal }, fn);
  }

  private readSessionCookie(req: Request): string | null {
    const cookie = req.headers.get('cookie') ?? '';
    const match = cookie.match(/(?:^|;\s*)autonnel_session=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }
}
