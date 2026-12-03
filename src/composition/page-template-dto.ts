import type { PageTemplateSummaryDto } from '@/contracts/pages';
import { toTemplateKey, type PageTemplateSummary } from '@/modules/authoring/application/page-template-service';

export function toPageTemplateDto(t: PageTemplateSummary): PageTemplateSummaryDto {
  return {
    id: t.id,
    key: toTemplateKey(t.id),
    name: t.name,
    pageType: t.pageType,
    defaultSlug: t.defaultSlug,
    createdAt: t.createdAt.toISOString(),
    createdBy: t.createdBy,
  };
}
