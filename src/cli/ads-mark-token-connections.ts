import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { getConfig } from '@/lib/config/get-config';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { WorkersTokenCipher } from '@/modules/acquisition-ads/infra/crypto/workers-token-cipher';
import { tokenCipherKeyBytes } from '@/modules/acquisition-ads/infra/crypto/token-cipher-key';
import { SealedToken } from '@/modules/acquisition-ads/domain/value-objects/sealed-token';
import type { TokenCipherPort } from '@/modules/acquisition-ads/application/ports/outbound';

interface ConnectionDb {
  adAccountConnection: {
    findMany(args: { where: { credentialKind: string } }): Promise<Array<{ id: string; refreshToken: unknown }>>;
    update(args: { where: { id: string }; data: { credentialKind: string } }): Promise<unknown>;
  };
}

export async function runMarkTokenConnections(prisma: ConnectionDb, tokenCipher: TokenCipherPort): Promise<{ marked: number }> {
  const rows = await prisma.adAccountConnection.findMany({ where: { credentialKind: 'OAUTH' } });
  let marked = 0;
  for (const row of rows) {
    const refresh = await tokenCipher.open(SealedToken.of(row.refreshToken as never));
    if (refresh !== '') continue;
    await prisma.adAccountConnection.update({ where: { id: row.id }, data: { credentialKind: 'TOKEN' } });
    marked++;
  }
  return { marked };
}

async function cipherForTenant(): Promise<TokenCipherPort> {
  const hex = (await getConfig<string>('ads.token_cipher.key', process.env.ADS_TOKEN_CIPHER_KEY)) ?? '';
  return WorkersTokenCipher.fromRawKey(tokenCipherKeyBytes(hex));
}

export async function runAdsMarkTokenConnectionsCli(_args: string[]): Promise<void> {
  try {
    const tenants = await getBasePrisma().adAccountConnection.findMany({ distinct: ['tenantId'], select: { tenantId: true } });
    for (const { tenantId } of tenants) {
      const { marked } = await runWithTenant(tenantId, async () =>
        runMarkTokenConnections(getTenantPrisma() as unknown as ConnectionDb, await cipherForTenant()),
      );
      process.stdout.write(`tenant ${tenantId}: connections marked conversions-only ${marked}\n`);
    }
    if (tenants.length === 0) process.stdout.write('No ad connections found.\n');
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
