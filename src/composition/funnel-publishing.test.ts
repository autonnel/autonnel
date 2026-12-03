import { describe, it, expect, vi, beforeEach } from 'vitest';

const { publish } = vi.hoisted(() => ({ publish: vi.fn() }));
vi.mock('@/modules/authoring/application/funnel-publishing-service', () => ({
  FunnelPublishingService: class {
    publish = publish;
  },
}));

import { publishFunnelForStep } from './funnel-publishing';

// Two funnels share the step slug "co"; only f-b's checkout page is attached to domain d-b.
function fakeDb() {
  const links = [
    { pageId: 'co-a', domainId: 'd-a', slug: 'co' },
    { pageId: 'co-b', domainId: 'd-b', slug: 'co' },
  ];
  return {
    pageDomain: {
      findFirst: vi.fn(async ({ where }: any) => links.find((l) => l.domainId === where.domainId && l.slug === where.slug) ?? null),
      findMany: vi.fn(async ({ where }: any) =>
        links.filter((l) => l.domainId === where.domainId && where.pageId.in.includes(l.pageId)).map((l) => ({ pageId: l.pageId })),
      ),
    },
    funnel: {
      findMany: vi.fn(async () => [
        { id: 'f-a', steps: [{ stepSlug: 'co', pageId: 'co-a' }] },
        { id: 'f-b', steps: [{ stepSlug: 'checkout', pageId: 'co-b' }] },
      ]),
    },
  };
}

beforeEach(() => {
  publish.mockReset();
  publish.mockResolvedValue({ version: 1 });
});

describe('publishFunnelForStep', () => {
  it('publishes the funnel whose step page is attached to the host domain', async () => {
    expect(await publishFunnelForStep(fakeDb() as never, 'co', 'd-b')).toBe(true);
    expect(publish).toHaveBeenCalledWith({ id: 'f-b', steps: [{ stepSlug: 'checkout', pageId: 'co-b' }] });
  });

  it('matches a step slug only when its page is on the domain', async () => {
    expect(await publishFunnelForStep(fakeDb() as never, 'co', 'd-a')).toBe(true);
    expect(publish).toHaveBeenCalledWith({ id: 'f-a', steps: [{ stepSlug: 'co', pageId: 'co-a' }] });
  });

  it('returns false when no funnel step lives on the domain', async () => {
    expect(await publishFunnelForStep(fakeDb() as never, 'co', 'd-c')).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});
