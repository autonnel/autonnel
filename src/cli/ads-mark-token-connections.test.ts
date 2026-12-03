import { describe, it, expect } from 'vitest';
import { runMarkTokenConnections } from './ads-mark-token-connections';

function setup() {
  const rows = [
    { id: 'tok', credentialKind: 'OAUTH', refreshToken: { ciphertext: 'empty', iv: 'i', tokenVersion: 1 } },
    { id: 'oa', credentialKind: 'OAUTH', refreshToken: { ciphertext: 'real', iv: 'i', tokenVersion: 1 } },
  ];
  const prisma = {
    adAccountConnection: {
      findMany: async ({ where }: { where: { credentialKind: string } }) => rows.filter((r) => r.credentialKind === where.credentialKind),
      update: async ({ where, data }: { where: { id: string }; data: { credentialKind: string } }) => {
        rows.find((r) => r.id === where.id)!.credentialKind = data.credentialKind;
      },
    },
  };
  const cipher = { seal: async () => { throw new Error('unused'); }, open: async (t: { ciphertext: string }) => (t.ciphertext === 'empty' ? '' : 'refresh') };
  return { rows, prisma, cipher };
}

describe('runMarkTokenConnections', () => {
  it('marks rows whose refresh token opens to empty string', async () => {
    const { rows, prisma, cipher } = setup();
    const res = await runMarkTokenConnections(prisma as never, cipher as never);
    expect(res).toEqual({ marked: 1 });
    expect(rows.map((r) => [r.id, r.credentialKind])).toEqual([['tok', 'TOKEN'], ['oa', 'OAUTH']]);
  });

  it('is idempotent', async () => {
    const { prisma, cipher } = setup();
    await runMarkTokenConnections(prisma as never, cipher as never);
    expect(await runMarkTokenConnections(prisma as never, cipher as never)).toEqual({ marked: 0 });
  });
});
