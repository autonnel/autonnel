import type { Attributes, TagEntity, TagKeyInfo, TagTypeInfo } from '@/lib/tags/filter';

export interface TagKeyOverviewDto extends TagKeyInfo {
  values: Array<{ id: string; value: string; counts: Record<TagEntity, number> }>;
}

export interface TagKeyInputDto {
  name: string;
  multi: boolean;
  requiredOn: TagEntity[];
  appliesTo: TagEntity[];
  restricted?: boolean;
}

export interface TagMoveResultDto {
  moved: number;
  conflicts: Array<{ entity: TagEntity; id: string; label: string; value: string }>;
}

type Done = { ok: true };

export interface TagsContracts {
  'GET /api/settings/tags': { input: null; output: { keys: TagKeyOverviewDto[]; types: TagTypeInfo[] } };
  'POST /api/settings/tags': { input: TagKeyInputDto; output: TagKeyInfo };
  'PUT /api/settings/tags': { input: { order: string[] }; output: Done };
  'PUT /api/settings/tags/:keyId': { input: Partial<TagKeyInputDto>; output: TagKeyInfo };
  'DELETE /api/settings/tags/:keyId': { input: null; output: Done };
  'POST /api/settings/tags/:keyId/values': { input: { value: string }; output: { id: string; value: string } };
  'PUT /api/settings/tags/values/:valueId': { input: { value: string }; output: Done };
  'DELETE /api/settings/tags/values/:valueId': { input: null; output: Done };
  'POST /api/settings/tags/values/move': { input: { valueIds: string[]; toKeyId: string }; output: TagMoveResultDto };
  'PUT /api/marketing/:id/tags': { input: { attributes: Attributes }; output: { attributes: Attributes } };
}
