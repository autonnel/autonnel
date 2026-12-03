import { AuthorizationService } from '../domain/services/authorization-service';
import { UserStatus } from '../domain/user-account';
import { runWithContext } from '../infra/als-tenant-context';
import type { ApiClientPrincipal } from '../../shared-kernel/principal';
import type {
  ApiKeyRepositoryPort, SecretGeneratorPort, ClockPort,
  UserRepositoryPort, MembershipRepositoryPort, RoleRepositoryPort,
} from './ports/outbound';

export class ApiAuthenticationService {
  private readonly authz = new AuthorizationService();

  constructor(
    private readonly apiKeys: ApiKeyRepositoryPort,
    private readonly secrets: SecretGeneratorPort,
    private readonly clock: ClockPort,
    private readonly users: UserRepositoryPort,
    private readonly memberships: MembershipRepositoryPort,
    private readonly roles: RoleRepositoryPort,
  ) {}

  // A key resolves to its owner's CURRENT permissions (optionally narrowed by the key's ceiling).
  // Keys without an owner, revoked or expired keys, and keys whose owner is deactivated or no
  // longer a member are rejected outright.
  async authenticate(authorizationHeader: string | null): Promise<ApiClientPrincipal | null> {
    const raw = this.extractBearer(authorizationHeader);
    if (!raw) return null;
    const keyHash = await this.secrets.hashSecret(raw);
    const found = await this.apiKeys.findByHashGlobal(keyHash);
    if (!found) return null;
    const { credential, tenantId } = found;
    const now = this.clock.now();
    const ownerUserId = credential.ownerUserId;
    if (!ownerUserId || !credential.isActive(now)) return null;

    const user = await this.users.findById(ownerUserId);
    if (!user || user.status !== UserStatus.Active) return null;

    // Role and membership repositories are tenant-scoped; resolve them inside the key's tenant.
    const ownerPermissions = await runWithContext({ tenantId, principal: null }, async () => {
      const membership = await this.memberships.findByUserAndTenant(ownerUserId, tenantId);
      if (!membership) return null;
      return this.authz.resolve(membership, await this.roles.listByTenant());
    });
    if (!ownerPermissions) return null;

    return {
      kind: 'apiClient',
      apiKeyId: credential.id,
      userId: ownerUserId,
      tenantId,
      permissions: credential.effectivePermissions(now, ownerPermissions),
      writeAccess: credential.writeAccess,
    };
  }

  private extractBearer(header: string | null): string | null {
    if (!header) return null;
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return null;
    return token;
  }
}
