import { describe, expect, it } from 'vitest';
import { diagnoseFunnel, type DiagnosisStep, type DiagnosisVisit } from './funnel-diagnosis';

const start = new Date('2026-12-21T08:00:00Z');
const end = new Date('2026-12-22T08:00:00Z');
const at = (minute: number) => new Date(start.getTime() + minute * 60_000);

const step = (pageId: string, type = 'CUSTOM', alsoStepOf: string[] = []): DiagnosisStep => ({
  stepSlug: pageId, pageId, name: pageId, type, landing: type === 'CUSTOM', alsoStepOf,
});
const visit = (visitorId: string, pageId: string, minute: number, extra: Partial<DiagnosisVisit> = {}): DiagnosisVisit => ({
  visitorId, pageId, funnelId: 'f1', firstAt: at(minute), lastAt: at(minute), viewed: true,
  measured: true, clicked: false, activeMs: 10_000, maxScrollPct: 50, ...extra,
});
const steps = [step('pre'), step('promote'), step('checkout', 'CHECKOUT')];
const run = (visits: DiagnosisVisit[], over = steps) => diagnoseFunnel({ funnelId: 'f1', steps: over, visits, start, end });
const codes = (r: ReturnType<typeof run>) => r.findings.map((f) => f.code);

describe('diagnoseFunnel', () => {
  it('finds visits split between two funnels', () => {
    const r = run([
      visit('a', 'pre', 1, { funnelId: 'old', clicked: true }),
      visit('a', 'promote', 2),
      visit('b', 'pre', 3, { funnelId: 'old' }),
    ]);
    const split = r.findings.find((f) => f.code === 'split_attribution')!;
    expect(split).toMatchObject({ pageId: 'pre', otherFunnelId: 'old' });
    expect(split.detail).toMatch(/^2 visitors .* and 1 of them/);
    expect(split.detail).toContain('no longer a step');
    const shared = run([visit('a', 'pre', 1, { funnelId: 'old' }), visit('a', 'promote', 2)], [step('pre', 'CUSTOM', ['old']), step('promote')]);
    expect(shared.findings[0].detail).toContain('still a step');
    expect(r.steps[0].visitors).toBe(0);
    expect(r.steps[0].recordedUnderOtherFunnels[0]).toMatchObject({ funnelId: 'old', visitors: 2, clickedButton: 1, continuedToNext: 1 });
  });

  it('does not call a page shared by independent funnels split', () => {
    const r = run([visit('a', 'pre', 1, { funnelId: 'old' }), visit('b', 'pre', 2)], [step('pre', 'CUSTOM', ['old']), step('checkout', 'CHECKOUT')]);
    expect(codes(r)).toEqual(['shared_page', 'small_sample']);
  });

  it('reports the time clicks stopped, across funnels', () => {
    const before = Array.from({ length: 25 }, (_, i) => visit(`b${i}`, 'pre', i, { funnelId: 'old', clicked: i % 4 === 0 }));
    const after = Array.from({ length: 26 }, (_, i) => visit(`n${i}`, 'pre', 100 + i, { maxScrollPct: i < 8 ? 100 : 20 }));
    const f = run([...before, ...after]).findings.find((x) => x.code === 'clicks_stopped')!;
    expect(f.detail).toContain('7 of 25 visitors clicked up to then, 0 of 26 since, although 8 of those');
    expect(f.detail).toContain(at(24).toISOString());
  });

  it('stays quiet when the silence is short or the click rate is low', () => {
    const low = Array.from({ length: 60 }, (_, i) => visit(`v${i}`, 'pre', i, { clicked: [0, 20, 40].includes(i) }));
    expect(codes(run(low))).not.toContain('clicks_stopped');
    const short = Array.from({ length: 20 }, (_, i) => visit(`v${i}`, 'pre', i, { clicked: i < 15 }));
    expect(codes(run(short))).not.toContain('clicks_stopped');
  });

  it('reports a page nobody clicks, ignoring visits without measurements', () => {
    const silent = Array.from({ length: 20 }, (_, i) => visit(`v${i}`, 'pre', i));
    expect(codes(run(silent))).toContain('no_clicks');
    expect(codes(run(silent.map((v) => ({ ...v, measured: false }))))).not.toContain('no_clicks');
  });

  it('reports clicks that never reach the next step', () => {
    const lost = Array.from({ length: 6 }, (_, i) => visit(`v${i}`, 'pre', i, { clicked: true }));
    expect(codes(run(lost))).toContain('clicks_without_arrival');
    expect(codes(run([...lost, ...lost.map((v) => ({ ...v, pageId: 'promote', clicked: false }))]))).not.toContain('clicks_without_arrival');
  });

  it('counts a visitor once per page and only later visits as continuing', () => {
    const r = run([visit('a', 'promote', 1), visit('a', 'pre', 5), visit('a', 'pre', 6, { funnelId: 'old', clicked: true })]);
    expect(r.steps[0]).toMatchObject({ visitors: 1, continuedToNext: 0 });
    expect(r.steps[0].timeline).toEqual([{ from: start.toISOString(), visitors: 1, measured: 1, clickedButton: 1, continuedToNext: 0 }]);
  });

  it('says when there are no visits, and widens buckets for longer ranges', () => {
    expect(codes(run([]))).toEqual(['no_visits']);
    expect(diagnoseFunnel({ funnelId: 'f1', steps, visits: [], start, end: new Date(start.getTime() + 10 * 86_400_000) }).bucket).toBe('day');
  });
});
