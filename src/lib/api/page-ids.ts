import { ApiError } from '@/lib/api/define-route';
import { PageDashboardError } from '@/modules/authoring/application/page-dashboard-service';

export const MAX_ATTACH_PAGE_IDS = 200;

export function readPageIds(input: { pageIds?: unknown } | null): string[] {
  if (!input) throw new ApiError(400, 'Invalid JSON body');
  const { pageIds } = input;
  if (!Array.isArray(pageIds) || pageIds.some((id) => typeof id !== 'string' || !id)) {
    throw new ApiError(400, 'pageIds must be an array of page ids');
  }
  if (pageIds.length > MAX_ATTACH_PAGE_IDS) {
    throw new ApiError(400, `pageIds accepts at most ${MAX_ATTACH_PAGE_IDS} entries`);
  }
  return pageIds;
}

export function mapDashboardError(err: unknown): never {
  if (err instanceof PageDashboardError) throw new ApiError(err.status, err.message);
  throw err;
}
