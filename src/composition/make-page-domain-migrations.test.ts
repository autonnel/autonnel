import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  roles: [] as Array<{ id: string; grants: string[] }>,
  primary: null as null | { id: string; logoUrl: string | null },
  legacyLogo: undefined as undefined | { url: string },
  updates: [] as unknown[],
  deleted: [] as string[],
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    role: {
      findMany: async () => state.roles,
      update: async (args: { where: { id: string }; data: { grants: string[] } }) => {
        state.updates.push(args);
        const role = state.roles.find((r) => r.id === args.where.id)!;
        role.grants = args.data.grants;
      },
    },
    domain: {
      findFirst: async () => state.primary,
      update: async (args: unknown) => { state.updates.push(args); },
    },
  }),
}));
vi.mock('@/lib/config/get-config', () => ({ getConfig: async () => null, setConfig: async () => {}, deleteConfig: async (k: string) => { state.deleted.push(k); } }));
vi.mock('@/lib/config/keys', () => ({ getBrandingLogo: async () => state.legacyLogo, ConfigKeys: { BRANDING_LOGO: { key: 'branding.logo' } } }));

import { migrateMergedDomainGrants, migrateLegacyBrandLogo } from './make-page-domain-backfill';

beforeEach(() => {
  state.updates = [];
  state.deleted = [];
});

describe('migrateMergedDomainGrants', () => {
  it('moves Branding and Custom Code grants onto the Domains permission', async () => {
    state.roles = [{ id: 'r1', grants: ['ORDERS', 'SETTINGS_BRANDING', 'SETTINGS_CUSTOM_CODE'] }];
    expect(await migrateMergedDomainGrants('t')).toBe(1);
    expect(state.roles[0].grants.sort()).toEqual(['ORDERS', 'SETTINGS_DOMAINS']);
  });
});

describe('migrateLegacyBrandLogo', () => {
  it('gives the old global logo to the primary domain once and drops the global key', async () => {
    state.legacyLogo = { url: 'https://cdn/legacy.png' };
    state.primary = { id: 'd1', logoUrl: null };
    expect(await migrateLegacyBrandLogo('t')).toBe(true);
    expect(state.updates).toEqual([{ where: { id: 'd1' }, data: { logoUrl: 'https://cdn/legacy.png' } }]);
    expect(state.deleted).toEqual(['branding.logo']);
  });

  it('keeps a logo the primary already has and waits while there is no domain', async () => {
    state.legacyLogo = { url: 'https://cdn/legacy.png' };
    state.primary = { id: 'd1', logoUrl: 'https://cdn/own.png' };
    expect(await migrateLegacyBrandLogo('t')).toBe(true);
    expect(state.updates).toEqual([]);
    state.primary = null;
    state.deleted = [];
    expect(await migrateLegacyBrandLogo('t')).toBe(false);
    expect(state.deleted).toEqual([]);
  });
});
