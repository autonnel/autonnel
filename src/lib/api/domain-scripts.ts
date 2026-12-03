import { ApiError } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import type { GlobalScript } from '@/modules/site-config/domain/global-script';
import type { ScriptDto } from '@/contracts/site-config';


export function toScriptDto(s: GlobalScript): ScriptDto {
  return { id: s.id, name: s.name, position: s.position, content: s.content, enabled: s.enabled, order: s.order };
}

export async function requireDomain(id: string | undefined): Promise<string> {
  if (!id || !(await makeSiteConfig().domains.list()).some((d) => d.id === id)) throw new ApiError(404, 'Domain not found');
  return id;
}
