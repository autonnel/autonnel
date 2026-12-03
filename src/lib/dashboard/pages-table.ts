import type { makeAuthoring } from '@/composition/make-authoring';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

export const PAGE_TYPES = ['CHECKOUT', 'THANKYOU', 'UPSELL', 'ERROR', 'CUSTOM'];
export const PAGE_STATUSES = ['DRAFT', 'PUBLISHED'];
const PER_PAGE = 20;

export interface PagesTableItem {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  updatedAt: Date;
  lockedAt?: Date | null;
  domains: Array<{ id: string; host: string; isPrimary: boolean; isDefault: boolean }>;
}

export interface PagesTableData {
  items: PagesTableItem[];
  bindings: Map<string, Array<{ funnelId: string; funnelName: string }>>;
  total: number;
  page: number;
  totalPages: number;
  search: string;
  filterType: string;
  filterStatus: string;
  filterFunnel: string;
}

export interface PagesTableFilters {
  search: string;
  filterType: string;
  filterStatus: string;
  filterFunnel: string;
  page: number;
}

export function readPagesTableFilters(params: URLSearchParams): PagesTableFilters {
  const type = (params.get('type') || '').toUpperCase();
  const status = (params.get('status') || '').toUpperCase();
  return {
    search: (params.get('q') || '').trim(),
    filterType: PAGE_TYPES.includes(type) ? type : '',
    filterStatus: PAGE_STATUSES.includes(status) ? status : '',
    filterFunnel: (params.get('funnel') || '').trim(),
    page: Math.max(1, parseInt(params.get('page') || '1', 10) || 1),
  };
}

export async function loadPagesTable(
  authoring: ReturnType<typeof makeAuthoring>,
  filters: PagesTableFilters,
  domainId?: string,
): Promise<PagesTableData> {
  const base = {
    search: filters.search,
    filterType: filters.filterType,
    filterStatus: filters.filterStatus,
    filterFunnel: filters.filterFunnel,
  };
  try {
    const result = await authoring.pageDashboard.list({
      search: filters.search || undefined,
      type: filters.filterType || undefined,
      status: filters.filterStatus || undefined,
      domainId,
      funnelId: filters.filterFunnel || undefined,
      page: filters.page,
      perPage: PER_PAGE,
    });
    const bindings = new Map<string, Array<{ funnelId: string; funnelName: string }>>();
    for (const b of result.bindings) {
      const arr = bindings.get(b.pageId) || [];
      arr.push({ funnelId: b.funnelId, funnelName: b.funnelName });
      bindings.set(b.pageId, arr);
    }
    return { ...base, items: result.items, bindings, total: result.total, page: result.page, totalPages: result.totalPages };
  } catch {
    return { ...base, items: [], bindings: new Map(), total: 0, page: filters.page, totalPages: 1 };
  }
}

async function loadFunnelOptions(): Promise<Array<{ id: string; name: string }>> {
  try {
    return (await getTenantPrisma().funnel.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    })) as Array<{ id: string; name: string }>;
  } catch {
    return [];
  }
}

// Filters from the URL plus the funnel dropdown options; an unknown funnel id is dropped.
export async function readPagesTableFiltersWithFunnels(
  params: URLSearchParams,
): Promise<{ filters: PagesTableFilters; funnelOptions: Array<{ id: string; name: string }> }> {
  const filters = readPagesTableFilters(params);
  const funnelOptions = await loadFunnelOptions();
  if (filters.filterFunnel !== 'none' && !funnelOptions.some((f) => f.id === filters.filterFunnel)) filters.filterFunnel = '';
  return { filters, funnelOptions };
}
