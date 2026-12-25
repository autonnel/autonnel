import { defineRoute } from '@/lib/api/define-route';
import { makeFunnelDashboard } from '@/composition/make-funnel-dashboard';
import { makeTags } from '@/composition/make-tags';
import { tagOptionGroups } from '@/lib/tags/filter';

// Values come from the funnels this person can see plus values nothing uses yet; restricted keys offer every listed value.
export const GET = defineRoute('GET /api/funnel/tags', { feature: 'FUNNELS' }, async () => {
  const tags = makeTags();
  const [keys, funnels, overview] = await Promise.all([tags.keys('funnel'), makeFunnelDashboard().funnels.list(), tags.overview()]);
  const groups = tagOptionGroups(funnels, keys).map((group) => {
    const key = overview.find((k) => k.name === group.key);
    if (!key) return group;
    if (key.restricted) return { key: group.key, single: group.single, restricted: true, options: key.values.map((v) => ({ value: v.value })) };
    const shown = new Set(group.options.map((o) => o.value.toLowerCase()));
    const unused = key.values
      .filter((v) => Object.values(v.counts).every((n) => n === 0) && !shown.has(v.value.toLowerCase()))
      .map((v) => ({ value: v.value, count: 0 }));
    if (unused.length === 0) return group;
    const options = [...group.options, ...unused].sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' }));
    return { ...group, options };
  });
  return { keys, groups };
});
