import { OrderTagsService, type OrderTagPort } from '@/modules/order-fulfillment/application/order-tags.service';
import { getPluginTaggables } from '@/lib/plugins/registry';
import { TagsService, type TagPluginType } from '@/modules/tags/application/tags.service';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

const pluginTypes = (): TagPluginType[] =>
  getPluginTaggables().map(({ pluginName, taggable }) => ({
    id: taggable.type,
    label: taggable.label,
    plural: taggable.plural,
    requirable: false,
    // Lazy: the plugin runtime itself builds on this module.
    labels: async (ids) => {
      const { makePluginRuntime } = await import('./plugin-runtime');
      return taggable.labels(makePluginRuntime(pluginName), ids);
    },
  }));

export const makeTags = (): TagsService => new TagsService(getTenantPrisma(), pluginTypes());

export function makeOrderTags(): OrderTagsService {
  const tags = makeTags();
  const port: OrderTagPort = {
    existing: async (ids) =>
      new Set((await getTenantPrisma().order.findMany({ where: { id: { in: [...ids] } }, select: { id: true } })).map((o) => o.id)),
    keys: () => tags.keys('order'),
    defaultKey: () => tags.defaultKey(),
    optionGroups: () => tags.optionGroups('order'),
    attributesOf: (ids) => tags.attributesOf('order', ids),
    plan: (id, patch) => tags.plan('order', id, patch),
    change: (ids, key, patch) => tags.changeOrders(ids, key, patch),
    set: (id, patch) => tags.set('order', id, patch),
  };
  return new OrderTagsService(port);
}
