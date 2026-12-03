import { describe, expect, it } from 'vitest';
import { toFeatureKey, type FeatureKey } from '@/modules/shared-kernel/feature-key';
import { channelKey, describeForEach, describeJudge, describeTrigger, forEachLimit, validateWatchSpec, watchTimezone, type WatchSpec } from './spec';
import { resolveDateMacros } from './dates';

const base = () => ({
  schedule: { cron: '0 9 * * *', timezone: 'Asia/Shanghai' },
  observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } }],
  judge: {
    tier: 'A',
    rule: { cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } },
    minSample: { path: 'm.total.lp1', min: 100 },
  },
  notify: { channels: [{ type: 'me' }] },
});

const errorsOf = (input: unknown) => {
  const r = validateWatchSpec(input);
  return r.ok ? [] : r.errors;
};

describe('validateWatchSpec', () => {
  it('accepts a valid spec and defaults cooldown', () => {
    const r = validateWatchSpec(base());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.spec.cooldownMinutes).toBe(60);
  });

  it('applies the minimum interval it is given', () => {
    const s = base();
    s.schedule.cron = '*/30 * * * *';
    expect(validateWatchSpec(s).ok).toBe(true);
    const r = validateWatchSpec(s, { minIntervalMinutes: 60 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/schedule: .*1 hour/);
  });

  it('accepts literal channels', () => {
    const s = base();
    s.notify.channels = [
      { type: 'pairing', pairingId: 'p1' },
      { type: 'email', recipients: ['a@b.co'] },
      { type: 'slack', webhookUrl: 'https://hooks.slack.com/x' },
      { type: 'webhook', url: 'http://example.com/h', secret: 's' },
    ] as any;
    expect(validateWatchSpec(s).ok).toBe(true);
  });

  it('rejects bad channels', () => {
    for (const ch of [
      { type: 'email', recipients: [] },
      { type: 'email', recipients: ['nope'] },
      { type: 'slack', webhookUrl: 'http://hooks.slack.com/x' },
      { type: 'webhook', url: 'ftp://x' },
    ]) {
      const s = base();
      s.notify.channels = [ch] as any;
      expect(validateWatchSpec(s).ok).toBe(false);
    }
  });

  it('minSample.min must be at least 1', () => {
    const s = base();
    s.judge.minSample.min = 0;
    expect(errorsOf(s).join(' ')).toContain('judge.minSample.min');
    s.judge.minSample.min = 1;
    expect(validateWatchSpec(s).ok).toBe(true);
  });

  it('accepts tier B and C shapes', () => {
    const b = { ...base(), schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Did sales look odd?', observeIds: ['m'], minSample: { path: 'm.total.lp1', min: 100 } } };
    const rb = validateWatchSpec(b);
    expect(rb.ok).toBe(true);
    if (rb.ok) expect(rb.spec.notify.explain).toBe(false);
    const c = { ...base(), observe: [], schedule: { cron: '0 */6 * * *', timezone: 'UTC' }, judge: { tier: 'C', task: 'Check the checkout works' } };
    expect(validateWatchSpec(c).ok).toBe(true);
    const e = { ...base(), notify: { channels: [{ type: 'me' }], explain: true } };
    const re = validateWatchSpec(e);
    expect(re.ok && re.spec.notify.explain).toBe(true);
  });

  it('rejects tier B with unknown observeIds, no observe steps or a bad question', () => {
    const judge = { tier: 'B', question: 'Odd?', observeIds: ['x'], minSample: { path: 'm.total.lp1', min: 100 } };
    const hourly = { cron: '0 * * * *', timezone: 'UTC' };
    expect(errorsOf({ ...base(), schedule: hourly, judge }).join('\n')).toMatch(/observeIds.*"x"/);
    expect(validateWatchSpec({ ...base(), schedule: hourly, observe: [], judge: { ...judge, observeIds: ['m'] } }).ok).toBe(false);
    expect(validateWatchSpec({ ...base(), schedule: hourly, judge: { ...judge, observeIds: ['m'], question: '' } }).ok).toBe(false);
    expect(validateWatchSpec({ ...base(), schedule: hourly, judge: { ...judge, observeIds: [] } }).ok).toBe(false);
  });

  it('tier B on query_metric needs minSample, tier C does not', () => {
    const hourly = { cron: '0 * * * *', timezone: 'UTC' };
    expect(errorsOf({ ...base(), schedule: hourly, judge: { tier: 'B', question: 'Odd?', observeIds: ['m'] } })).toContain(
      "Metric watches need judge.minSample, for example { path: 'm.total.lp1', min: 100 }.",
    );
    expect(validateWatchSpec({ ...base(), schedule: { cron: '0 0 * * *', timezone: 'UTC' }, judge: { tier: 'C', task: 'Look' } }).ok).toBe(true);
  });

  it('applies tier minimum intervals on top of the tenant minimum', () => {
    const b = (cron: string) => ({ ...base(), schedule: { cron, timezone: 'UTC' }, judge: { tier: 'B', question: 'Odd?', observeIds: ['m'], minSample: { path: 'm.total.lp1', min: 100 } } });
    expect(validateWatchSpec(b('0 * * * *')).ok).toBe(true);
    expect(errorsOf(b('*/30 * * * *')).join(' ')).toMatch(/schedule: .*1 hour/);
    expect(validateWatchSpec(b('0 * * * *'), { minIntervalMinutes: 120 }).ok).toBe(false);
    const c = (cron: string) => ({ ...base(), observe: [], schedule: { cron, timezone: 'UTC' }, judge: { tier: 'C', task: 'Look' } });
    expect(validateWatchSpec(c('0 */6 * * *')).ok).toBe(true);
    expect(validateWatchSpec(c('0 */3 * * *')).ok).toBe(false);
    expect(validateWatchSpec({ ...base(), schedule: { cron: '*/5 * * * *', timezone: 'UTC' } }).ok).toBe(true);
  });

  it('metric spec without minSample rejected', () => {
    const s = base() as any;
    delete s.judge.minSample;
    expect(errorsOf(s)).toContain(
      "Metric watches need judge.minSample, for example { path: 'm.total.lp1', min: 100 }.",
    );
  });

  it('non-metric spec without minSample is fine', () => {
    const s = base() as any;
    s.observe = [{ id: 'h', tool: 'get_system_health', args: {} }];
    s.judge = { tier: 'A', rule: { cmp: '>', left: { count: 'h.issues' }, right: { num: 0 } } };
    expect(validateWatchSpec(s).ok).toBe(true);
  });

  it('rule path to an undeclared observe id rejected', () => {
    const s = base() as any;
    s.judge.rule = { and: [s.judge.rule, { any: { path: 'x.sites', where: { cmp: '>', left: { path: '$.a' }, right: { num: 0 } } } }] };
    expect(errorsOf(s).join('\n')).toMatch(/x\.sites/);
    const t = base();
    t.judge.minSample.path = 'q.total.lp1';
    expect(errorsOf(t).join('\n')).toMatch(/q\.total\.lp1/);
  });

  it('rejects $ paths outside any/all and non-$ paths inside where', () => {
    const s = base() as any;
    s.judge.rule = { cmp: '>', left: { path: '$.a' }, right: { num: 0 } };
    expect(validateWatchSpec(s).ok).toBe(false);
  });

  it('rejects bad observe ids, duplicates and step counts', () => {
    const s = base() as any;
    s.observe = [s.observe[0], { ...s.observe[0] }];
    expect(errorsOf(s).join('\n')).toMatch(/duplicate/i);
    const t = base() as any;
    t.observe[0].id = 'M1';
    expect(validateWatchSpec(t).ok).toBe(false);
    const u = base() as any;
    u.observe = [];
    expect(validateWatchSpec(u).ok).toBe(false);
    const v = base() as any;
    v.observe = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, tool: 'get_system_health', args: {} }));
    expect(validateWatchSpec(v).ok).toBe(false);
  });

  it('enforces cooldown, message and channel limits', () => {
    expect(validateWatchSpec({ ...base(), cooldownMinutes: 4 }).ok).toBe(false);
    expect(validateWatchSpec({ ...base(), cooldownMinutes: 10081 }).ok).toBe(false);
    expect(validateWatchSpec({ ...base(), cooldownMinutes: 30.5 }).ok).toBe(false);
    const s = base() as any;
    s.notify.message = 'x'.repeat(501);
    expect(validateWatchSpec(s).ok).toBe(false);
    const t = base() as any;
    t.notify.channels = Array.from({ length: 6 }, () => ({ type: 'me' }));
    expect(validateWatchSpec(t).ok).toBe(false);
  });

  it('rejects bad schedules', () => {
    const s = base();
    s.schedule.cron = '* * * * *';
    expect(errorsOf(s).join('\n')).toMatch(/5 minutes/);
    const t = base();
    t.schedule.timezone = 'Nowhere/City';
    expect(validateWatchSpec(t).ok).toBe(false);
  });

  it('rejects specs over 32 KB', () => {
    const s = base() as any;
    s.observe[0].args.pad = 'x'.repeat(33 * 1024);
    expect(errorsOf(s).join('\n')).toMatch(/32 KB/);
  });

  it('rejects deeply nested rules without throwing', () => {
    const s = base() as any;
    let rule: any = s.judge.rule;
    for (let i = 0; i < 3500; i++) rule = { not: rule };
    s.judge.rule = rule;
    let r: ReturnType<typeof validateWatchSpec> | undefined;
    expect(() => (r = validateWatchSpec(s))).not.toThrow();
    expect(r!.ok).toBe(false);
    expect(errorsOf(s)).toContain('Rule is nested too deeply (max 32 levels).');
  });

  it('accepts bare $ inside any/all', () => {
    const s = base() as any;
    s.observe = [{ id: 'm', tool: 'list_dispatches', args: {} }];
    s.judge = { tier: 'A', rule: { any: { path: 'm.errors', where: { contains: { path: '$', text: 'timeout' } } } } };
    expect(validateWatchSpec(s).ok).toBe(true);
  });

  it('rejects malformed rules', () => {
    const s = base() as any;
    s.judge.rule = { cmp: '~', left: { num: 1 }, right: { num: 2 } };
    expect(validateWatchSpec(s).ok).toBe(false);
  });
});

describe('describeJudge', () => {
  it('reads each tier', () => {
    const r = validateWatchSpec(base());
    expect(r.ok && describeJudge(r.spec)).toBe('m.total.paid < 5');
    expect(describeJudge({ judge: { tier: 'B', question: 'Odd?', observeIds: ['m'] } } as unknown as WatchSpec)).toBe('Asks: Odd?');
    expect(describeJudge({ judge: { tier: 'C', task: 'Look around' } } as unknown as WatchSpec)).toBe('Investigates: Look around');
  });
});

const perms = (...keys: string[]) => {
  const set = new Set(keys.map(toFeatureKey));
  return { has: (k: FeatureKey) => set.has(k) };
};
const PAGES = perms('PAGES');

const eventBase = (): any => ({
  trigger: { events: { actions: ['page.deleted', 'page.slug_changed'] } },
  observe: [],
  judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 10 } } },
  notify: { channels: [{ type: 'me' }] },
});

const eventErrors = (input: unknown, permissions = PAGES) => {
  const r = validateWatchSpec(input, { permissions });
  return r.ok ? [] : r.errors;
};

describe('event watches', () => {
  it('accepts an event watch without schedule or observe steps', () => {
    const r = validateWatchSpec(eventBase(), { permissions: PAGES });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.spec.schedule).toBeUndefined();
      expect(r.spec.trigger?.events.actions).toEqual(['page.deleted', 'page.slug_changed']);
    }
  });

  it('needs exactly one of schedule and trigger', () => {
    expect(eventErrors({ ...eventBase(), schedule: { cron: '0 9 * * *', timezone: 'UTC' } }).join(' ')).toMatch(/either a schedule or trigger\.events/);
    const { trigger: _t, ...neither } = eventBase();
    expect(eventErrors(neither).join(' ')).toMatch(/needs a schedule or trigger\.events/);
  });

  it('rejects unknown actions and lists the valid groups', () => {
    const s = eventBase();
    s.trigger.events.actions = ['page.exploded'];
    const errors = eventErrors(s).join(' ');
    expect(errors).toMatch(/Unknown action "page\.exploded"/);
    expect(errors).toContain('page.*');
    expect(errors).toContain('request');
    s.trigger.events.actions = ['nope.*'];
    expect(eventErrors(s).join(' ')).toMatch(/Unknown action "nope\.\*"/);
  });

  it('rejects coalescing actions, which keep their seq, and points at page.published', () => {
    const s = eventBase();
    s.trigger.events.actions = ['page.content_saved'];
    const errors = eventErrors(s).join(' ');
    expect(errors).toMatch(/"page\.content_saved" cannot trigger a watch/);
    expect(errors).toMatch(/Draft saves do not change what visitors see; use page\.published/);
    s.trigger.events.actions = ['page.*'];
    expect(eventErrors(s)).toEqual([]);
  });

  it('accepts prefix patterns that cover known actions', () => {
    const s = eventBase();
    s.trigger.events.actions = ['funnel.*'];
    expect(eventErrors(s, perms('FUNNELS'))).toEqual([]);
  });

  it('checks the owner holds the feature of each action', () => {
    const s = eventBase();
    s.trigger.events.actions = ['request'];
    expect(eventErrors(s).join(' ')).toMatch(/"request" needs the SETTINGS_AUDIT permission/);
    expect(eventErrors(s, perms('SETTINGS_AUDIT'))).toEqual([]);
    expect(eventErrors(eventBase(), perms('FUNNELS')).join(' ')).toMatch(/"page\.deleted" needs the PAGES permission/);
    const r = validateWatchSpec(eventBase());
    expect(r.ok).toBe(false);
  });

  it('limits actions and entity ids', () => {
    const s = eventBase();
    s.trigger.events.actions = [];
    expect(validateWatchSpec(s, { permissions: PAGES }).ok).toBe(false);
    s.trigger.events.actions = Array.from({ length: 21 }, () => 'page.deleted');
    expect(validateWatchSpec(s, { permissions: PAGES }).ok).toBe(false);
    const t = eventBase();
    t.trigger.events.entityType = 'page';
    t.trigger.events.entityIds = Array.from({ length: 51 }, (_, i) => `p${i}`);
    expect(validateWatchSpec(t, { permissions: PAGES }).ok).toBe(false);
    t.trigger.events.entityIds = ['p1'];
    expect(validateWatchSpec(t, { permissions: PAGES }).ok).toBe(true);
  });

  it('allows tier B with no observe steps and keeps the 5 step limit', () => {
    const b = { ...eventBase(), judge: { tier: 'B', question: 'Was this page live?', observeIds: [] } };
    expect(eventErrors(b)).toEqual([]);
    const many = { ...eventBase(), observe: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, tool: 'get_system_health', args: {} })) };
    expect(validateWatchSpec(many, { permissions: PAGES }).ok).toBe(false);
  });

  it('rule paths may start with event, and observe may not use the id event', () => {
    const s = eventBase();
    s.judge.rule = { cmp: '>', left: { path: 'x.count' }, right: { num: 1 } };
    expect(eventErrors(s).join(' ')).toMatch(/x\.count/);
    const t = eventBase();
    t.observe = [{ id: 'event', tool: 'get_system_health', args: {} }];
    expect(eventErrors(t).join(' ')).toMatch(/"event" is reserved/);
  });

  it('validates $event macros and allows them only on event watches', () => {
    const s = eventBase();
    s.observe = [{ id: 'p', tool: 'get_page', args: { pageId: '$event.context.pages.0.pageId', id: '$event.entityId', day: '$today' } }];
    expect(eventErrors(s)).toEqual([]);
    s.observe[0].args.bad = '$event.secret';
    expect(eventErrors(s).join(' ')).toMatch(/\$event\.secret/);
    const scheduled = base() as any;
    scheduled.observe[0].args.pageId = '$event.entityId';
    expect(errorsOf(scheduled).join(' ')).toMatch(/only in event watches/);
  });

  it('scheduled watches still validate without permissions', () => {
    expect(validateWatchSpec(base()).ok).toBe(true);
  });
});

describe('describeTrigger', () => {
  it('reads the actions of an event watch', () => {
    const r = validateWatchSpec(eventBase(), { permissions: PAGES });
    expect(r.ok && describeTrigger(r.spec)).toBe('When: page deleted, page slug changed');
    const s = eventBase();
    s.trigger.events = { actions: ['page.*'], entityType: 'page', entityIds: ['p1', 'p2'] };
    const r2 = validateWatchSpec(s, { permissions: PAGES });
    expect(r2.ok && describeTrigger(r2.spec)).toBe('When: any page change, for page p1, p2');
  });

  it('is empty for a scheduled watch', () => {
    const r = validateWatchSpec(base());
    expect(r.ok && describeTrigger(r.spec)).toBe('');
  });
});

describe('event watch timezone', () => {
  it('resolves date macros in the trigger timezone', () => {
    const s = eventBase();
    s.trigger.events.timezone = 'Asia/Shanghai';
    const r = validateWatchSpec(s, { permissions: PAGES });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(watchTimezone(r.spec)).toBe('Asia/Shanghai');
    // 02:00 in Shanghai is still the previous day in UTC.
    const at = new Date('2026-12-02T18:00:00Z');
    expect(resolveDateMacros({ d: '$today', y: '$today-1' }, at, watchTimezone(r.spec))).toEqual({ d: '2026-12-03', y: '2026-12-02' });
  });

  it('rejects an unknown trigger timezone', () => {
    const s = eventBase();
    s.trigger.events.timezone = 'Nowhere/City';
    expect(eventErrors(s).join(' ')).toMatch(/trigger\.events\.timezone/);
  });
});

describe('forEach', () => {
  const collection = (over: Record<string, any> = {}) => ({
    schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
    forEach: { tool: 'list_live_pages', args: { days: 3 }, key: 'pageId' },
    observe: [{ id: 'p', tool: 'probe_url', args: { url: '$item.url' } }],
    judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'p.status' }, right: { num: 200 } } },
    notify: { channels: [{ type: 'me' }] },
    ...over,
  });

  it('accepts a collection watch whose rule reads item and observe results', () => {
    expect(errorsOf(collection())).toEqual([]);
    expect(errorsOf(collection({ observe: [], judge: { tier: 'A', rule: { cmp: '>', left: { path: 'item.adVisits' }, right: { num: 0 } } } }))).toEqual([]);
    expect(errorsOf(collection({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Broken?', observeIds: [] } }))).toEqual([]);
  });

  it('rejects forEach on an event watch', () => {
    const s = collection({ trigger: { events: { actions: ['page.published'] } } });
    delete (s as any).schedule;
    const r = validateWatchSpec(s, { permissions: { has: () => true } });
    expect(r.ok ? [] : r.errors).toContain('forEach works only on scheduled watches: an event watch already checks each matching change.');
  });

  it('rejects $item outside forEach, malformed $item macros, item as an observe id and macros in forEach.args', () => {
    const plain = collection();
    delete (plain as any).forEach;
    expect(errorsOf(plain).join(' ')).toMatch(/\$item macros work only in forEach watches/);
    expect(errorsOf(collection({ observe: [{ id: 'p', tool: 'probe_url', args: { url: '$item' } }] })).join(' ')).toMatch(/"\$item" is not an \$item field/);
    expect(errorsOf(collection({ observe: [{ id: 'item', tool: 'probe_url', args: {} }] })).join(' ')).toMatch(/reserved for the current item/);
    expect(errorsOf(collection({ forEach: { tool: 'list_live_pages', args: { host: '$item.host' }, key: 'pageId' } }))).toContain('forEach.args: only date macros work here.');
  });

  it('rejects item paths without forEach and a bad key', () => {
    const plain = collection({ judge: { tier: 'A', rule: { cmp: '>', left: { path: 'item.adVisits' }, right: { num: 0 } } }, observe: [{ id: 'p', tool: 'probe_url', args: {} }] });
    delete (plain as any).forEach;
    expect(errorsOf(plain).join(' ')).toMatch(/Path "item.adVisits" must start with a declared observe id/);
    expect(errorsOf(collection({ forEach: { tool: 'list_live_pages', args: {}, key: 'a.b' } })).join(' ')).toMatch(/forEach.key/);
  });

  it('limits items per run: 50 at most, 20 for AI tiers', () => {
    expect(errorsOf(collection({ forEach: { tool: 'list_live_pages', args: {}, key: 'pageId', limit: 51 } })).join(' ')).toMatch(/forEach.limit/);
    const b = collection({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, forEach: { tool: 'list_live_pages', args: {}, key: 'pageId', limit: 30 }, judge: { tier: 'B', question: 'Broken?', observeIds: [] } });
    expect(errorsOf(b)).toContain('forEach.limit: tier B watches check at most 20 items per run.');
    const parsed = validateWatchSpec(collection());
    expect(parsed.ok && forEachLimit(parsed.spec)).toBe(50);
    expect(forEachLimit({ forEach: { tool: 't', args: {}, key: 'k' }, judge: { tier: 'C', task: 'x' } })).toBe(20);
    expect(parsed.ok && describeForEach(parsed.spec)).toBe('For each item of list_live_pages (by pageId, up to 50 per run)');
  });
});

describe('channelKey', () => {
  it('compares channels by type and destination', () => {
    expect(channelKey({ type: 'me' })).toBe(channelKey({ type: 'me' }));
    expect(channelKey({ type: 'pairing', pairingId: 'p1' })).not.toBe(channelKey({ type: 'pairing', pairingId: 'p2' }));
    expect(channelKey({ type: 'email', recipients: ['b@x.com', 'A@x.com'] })).toBe(channelKey({ type: 'email', recipients: ['a@x.com', 'b@x.com'] }));
    expect(channelKey({ type: 'slack', webhookUrl: 'https://hooks.slack.com/a' })).not.toBe(channelKey({ type: 'slack', webhookUrl: 'https://hooks.slack.com/b' }));
    expect(channelKey({ type: 'webhook', url: 'https://h.example/x', secret: 's1' })).toBe(channelKey({ type: 'webhook', url: 'https://h.example/x', secret: 's1' }));
    expect(channelKey({ type: 'webhook', url: 'https://h.example/x', secret: 's1' })).not.toBe(channelKey({ type: 'webhook', url: 'https://h.example/x', secret: 's2' }));
    expect(channelKey({ type: 'webhook', url: 'https://h.example/x', secret: 's1' })).not.toContain('s1');
    expect(channelKey({ type: 'webhook', url: 'https://h.example/x' })).not.toBe(channelKey({ type: 'slack', webhookUrl: 'https://h.example/x' }));
  });
});
