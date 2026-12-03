import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { auditHistoryHref, auditEntityHref } from './links';
import { loadAuditLogPage } from './page';

const deps = (granted: boolean) => ({
  hasFeature: vi.fn(async () => granted),
  actorOptions: vi.fn(async () => ({ users: [{ id: 'u1', label: 'Ann' }], keys: [{ id: 'k1', label: 'Bot' }] })),
  timezone: async () => 'Asia/Shanghai',
});

describe('loadAuditLogPage', () => {
  it('sends anonymous visitors to /login', async () => {
    const d = deps(true);
    expect(await loadAuditLogPage({ authenticated: false, user: null }, new URLSearchParams(), d)).toEqual({ redirect: '/login' });
    expect(d.hasFeature).not.toHaveBeenCalled();
  });

  it('redirects home without SETTINGS_AUDIT', async () => {
    const d = deps(false);
    expect(await loadAuditLogPage({ authenticated: true, user: { id: 'u1' } }, new URLSearchParams(), d)).toEqual({ redirect: '/' });
    expect(d.hasFeature).toHaveBeenCalledWith('u1', 'settings.audit');
    expect(d.actorOptions).not.toHaveBeenCalled();
  });

  it('returns the filter options and the initial query from the URL', async () => {
    const out = await loadAuditLogPage(
      { authenticated: true, user: { id: 'u1' } },
      new URLSearchParams('entityType=page&entityId=p1&range=365d&bogus=1'),
      deps(true),
    );
    expect(out).toEqual({
      props: {
        timezone: 'Asia/Shanghai',
        actors: { users: [{ id: 'u1', label: 'Ann' }], keys: [{ id: 'k1', label: 'Bot' }] },
        initialQuery: { entityType: 'page', entityId: 'p1', range: '365d' },
      },
    });
  });

  it('the page uses the loader', () => {
    const source = readFileSync(path.join(process.cwd(), 'src/pages/settings/audit-log.astro'), 'utf-8');
    expect(source).toContain('loadAuditLogPage(');
    expect(source).toContain("'redirect' in page");
  });
});

describe('links', () => {
  it('builds History links filtered to the entity over the whole retention', () => {
    expect(auditHistoryHref('page', 'p 1')).toBe('/settings/audit-log?entityType=page&entityId=p+1&range=365d');
  });

  it('links entities to where they live', () => {
    const e = (entityType: string, entityId: string | null, funnelIds: string[] = []) =>
      auditEntityHref({ entityType, entityId, context: { scoped: true, funnelIds, pages: [] } });
    expect(e('page', 'p1')).toBe('/page/p1');
    expect(e('funnel', 'f1')).toBe('/funnel/f1');
    expect(e('experiment', 'x1', ['f2'])).toBe('/funnel/f2/experiment');
    expect(e('experiment', 'x1')).toBeNull();
    expect(e('domain', 'd/1')).toBe('/pages/domains/d%2F1');
    expect(e('user', 'u1')).toBe('/settings/users');
    expect(e('role', 'r1')).toBe('/settings/permissions');
    expect(e('api_key', 'k1')).toBe('/settings/api-keys');
    expect(e('payment_account', 'a1')).toBe('/payment');
    expect(e('watch', 'w1')).toBe('/agent/watches');
    expect(e('agent_settings', null)).toBe('/settings/agent');
    expect(
      auditEntityHref({ action: 'agent.access_changed', entityType: 'agent_settings', entityId: null, context: null }),
    ).toBe('/settings/api-keys');
    expect(e('invitation', 'i1')).toBe('/settings/users');
    expect(e('request', null)).toBeNull();
    expect(e('page', null)).toBeNull();
  });
});

describe('History links', () => {
  it.each([
    ['src/pages/page/[pageId].astro', "auditHistoryHref('page', page.id)"],
    ['src/pages/funnel/[funnelId]/index.astro', "auditHistoryHref('funnel', funnelId!)"],
    ['src/pages/pages/domains/[id].astro', "auditHistoryHref('domain', domain.id)"],
  ])('%s shows History only with SETTINGS_AUDIT', (file, call) => {
    const source = readFileSync(path.join(process.cwd(), file), 'utf-8');
    expect(source).toContain(`(await userHasFeature(auth.user.id, FEATURES.SETTINGS_AUDIT)) ? ${call} : null`);
    expect(source).toMatch(/historyHref/);
  });
});
