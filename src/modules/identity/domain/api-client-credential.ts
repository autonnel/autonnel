import { PermissionSet } from './permission-set';

export enum ApiKeyStatus {
  Active = 'active',
  Revoked = 'revoked',
}

interface ApiKeyState {
  id: string;
  name: string | null;
  prefix: string;
  status: ApiKeyStatus;
  ownerUserId: string | null;
  // Optional ceiling on top of the owner's permissions; null means the key acts with everything the owner has.
  scope: PermissionSet | null;
  writeAccess: boolean;
  expiresAt: Date | null;
  createdAt: Date | null;
}

type RehydrateInput = Omit<ApiKeyState, 'name' | 'createdAt' | 'ownerUserId'> & {
  name?: string | null;
  createdAt?: Date | null;
  ownerUserId?: string | null;
};

// Only the hash persists. A key never holds permissions of its own: it acts as its owner,
// so demoting, suspending or deactivating the owner takes effect on the next request.
export class ApiClientCredential {
  private constructor(private state: ApiKeyState) {}

  static rehydrate(state: RehydrateInput): ApiClientCredential {
    return new ApiClientCredential({ name: null, createdAt: null, ownerUserId: null, ...state });
  }

  get id() { return this.state.id; }
  get name() { return this.state.name; }
  get prefix() { return this.state.prefix; }
  get ownerUserId() { return this.state.ownerUserId; }
  get scope() { return this.state.scope; }
  get writeAccess() { return this.state.writeAccess; }
  get status() { return this.state.status; }
  get expiresAt() { return this.state.expiresAt; }
  get createdAt() { return this.state.createdAt; }

  isActive(now: Date): boolean {
    if (this.state.status === ApiKeyStatus.Revoked) return false;
    if (this.state.expiresAt && now > this.state.expiresAt) return false;
    return true;
  }

  isOwnedBy(userId: string): boolean {
    return this.state.ownerUserId !== null && this.state.ownerUserId === userId;
  }

  setWriteAccess(writeAccess: boolean): void {
    this.state.writeAccess = writeAccess;
  }

  effectivePermissions(now: Date, ownerPermissions: PermissionSet): PermissionSet {
    if (!this.isActive(now) || this.state.ownerUserId === null) return PermissionSet.empty();
    return this.state.scope ? ownerPermissions.intersect(this.state.scope) : ownerPermissions;
  }

  revoke(): void {
    this.state.status = ApiKeyStatus.Revoked;
  }

  snapshot(): Readonly<ApiKeyState> {
    return { ...this.state };
  }
}
