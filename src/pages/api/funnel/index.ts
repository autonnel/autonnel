import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeFunnelDashboard } from '@/composition/make-funnel-dashboard';
import { createFunnelWithDefaults } from '@/composition/create-funnel-with-defaults';
import { PageDashboardError } from '@/modules/authoring/application/page-dashboard-service';
import type { FunnelSummary } from '@/modules/funnel-dashboard/application/ports';
import type { FunnelDto } from '@/contracts/funnel';
import { TagValidationError } from '@/lib/funnels/tags';

export function toFunnelDto(f: FunnelSummary): FunnelDto {
  return {
    id: f.id,
    name: f.name,
    description: f.description,
    tags: f.tags,
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString(),
  };
}

export const GET = defineRoute('GET /api/funnel', { feature: 'FUNNELS' }, async () => {
  const { funnels } = makeFunnelDashboard();
  const rows = await funnels.list();
  return { funnels: rows.map(toFunnelDto) };
});

export const POST = defineRoute('POST /api/funnel', { feature: 'FUNNELS', status: 201 }, async ({ input, locals }) => {
  if (!input?.name) throw new ApiError(400, 'Name is required');
  try {
    return toFunnelDto(await createFunnelWithDefaults({ name: input.name, description: input.description, tags: input.tags, locals }));
  } catch (err) {
    if (err instanceof PageDashboardError) throw new ApiError(err.status, err.message);
    if (err instanceof TagValidationError) throw new ApiError(400, err.message);
    throw err;
  }
});
