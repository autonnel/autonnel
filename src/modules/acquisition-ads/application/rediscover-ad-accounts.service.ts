import { AdAccountConnection } from '../domain/connection/ad-account-connection';
import type {
  AdAccountDiscoveryPort, ConnectionRepositoryPort, DestinationDiscoveryPort, TokenCipherPort,
} from './ports/outbound';

interface LoggerLike {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
}

interface Deps {
  accountDiscoveryFor(platform: string): AdAccountDiscoveryPort;
  discoveryFor(platform: string): DestinationDiscoveryPort;
  tokenCipher: TokenCipherPort;
  connectionRepo: ConnectionRepositoryPort;
  newId: () => string;
  logger: LoggerLike;
}

export interface RediscoverSummary {
  grants: number;
  failedGrants: number;
  newConnectionIds: string[];
}

// Accounts are otherwise only discovered at authorization time, so an ad account created or
// shared with the authorizing user afterwards never syncs. Each distinct OAuth grant already
// stored is re-listed and any account it can now see gets its own connection sharing that grant.
export class RediscoverAdAccountsService {
  constructor(private readonly deps: Deps) {}

  async rediscover(): Promise<RediscoverSummary> {
    const all = await this.deps.connectionRepo.list();
    const known = new Set(all.map((c) => `${c.platform}:${c.externalAccountId}`));

    const grants = new Map<string, { source: AdAccountConnection; accessToken: string }>();
    for (const c of all) {
      if (c.credentialKind !== 'OAUTH' || c.status !== 'ACTIVE') continue;
      let accessToken: string;
      try {
        accessToken = await this.deps.tokenCipher.open(c.accessToken);
      } catch {
        continue;
      }
      const key = `${c.platform}:${accessToken}`;
      const current = grants.get(key);
      if (!current || c.accessTokenExpiresAt > current.source.accessTokenExpiresAt) {
        grants.set(key, { source: c, accessToken });
      }
    }

    const summary: RediscoverSummary = { grants: grants.size, failedGrants: 0, newConnectionIds: [] };
    for (const { source, accessToken } of grants.values()) {
      let accounts;
      try {
        accounts = await this.deps.accountDiscoveryFor(source.platform).listAccounts({ accessToken });
      } catch (err) {
        summary.failedGrants += 1;
        this.deps.logger.warn('ad account rediscovery failed for one grant', {
          platform: source.platform,
          sourceConnectionId: source.id,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      for (const account of accounts) {
        const key = `${source.platform}:${account.externalAccountId}`;
        if (known.has(key)) continue;
        try {
          const connection = AdAccountConnection.connect({
            id: this.deps.newId(),
            platform: source.platform,
            externalAccountId: account.externalAccountId,
            accessToken: source.accessToken,
            refreshToken: source.refreshToken,
            accessTokenExpiresAt: source.accessTokenExpiresAt,
            grantedScopes: source.grantedScopes,
            requiredConversionScopes: source.requiredConversionScopes,
            displayName: account.name,
          });
          const destinations = await this.deps.discoveryFor(source.platform).discover({
            accessToken,
            externalAccountId: account.externalAccountId,
          });
          for (const d of destinations) connection.addDestination(d);
          await this.deps.connectionRepo.save(connection);
          if (account.currency || account.timezone) {
            await this.deps.connectionRepo.saveDiscoveredMeta({
              platform: source.platform,
              externalAccountId: account.externalAccountId,
              currency: account.currency,
              timezone: account.timezone,
            });
          }
          known.add(key);
          summary.newConnectionIds.push(connection.id);
          this.deps.logger.info('connected newly visible ad account', {
            platform: source.platform,
            externalAccountId: account.externalAccountId,
            connectionId: connection.id,
          });
        } catch (err) {
          this.deps.logger.warn('failed to persist a rediscovered ad account', {
            platform: source.platform,
            externalAccountId: account.externalAccountId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    return summary;
  }
}
