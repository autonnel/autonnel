import type { Attributes, TagKeyInfo, TagOptionGroup } from '@/lib/tags/filter';

export interface FunnelUrlDto {
  domain: string;
  /** Without a leading slash. */
  path: string;
  /** The domain is the first page's and changes with it. */
  followsPage: boolean;
}

export interface FunnelUrlInputDto {
  /** Omit it to follow the first page's domain. */
  domain?: string | null;
  path: string;
}

export interface FunnelDto {
  id: string;
  name: string;
  description: string | null;
  /** Values of the default tag key. */
  tags: string[];
  /** Tag key name to its values. */
  attributes: Attributes;
  /** The funnel's own address; null means its first page's address is used. */
  url: FunnelUrlDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface FunnelListDto {
  funnels: FunnelDto[];
}

export type ScriptPosition = 'HEAD' | 'BODY_START' | 'BODY_END';

export interface FunnelScriptDto {
  id: string;
  name: string;
  position: ScriptPosition;
  content: string;
  isActive: boolean;
  order: number;
}

export interface FunnelScriptCreateInput {
  name: string;
  position: ScriptPosition;
  content: string;
  isActive?: boolean;
  order?: number;
}

export interface FunnelScriptUpdateInput {
  scriptId: string;
  name?: string;
  position?: ScriptPosition;
  content?: string;
  isActive?: boolean;
  order?: number;
}

export type ExperimentGoalDto = { kind: 'order' } | { kind: 'step_reached'; stepId: string };

export interface ExperimentArmDto {
  id: string;
  name: string;
  isControl: boolean;
  weight: number;
  pct: number;
  targetFunnelId: string | null;
  targetPageId: string | null;
  targetLabel: string;
  order: number;
}

export interface ExperimentDto {
  id: string;
  funnelId: string;
  name: string;
  status: 'draft' | 'running' | 'concluded';
  goal: ExperimentGoalDto;
  winnerArmId: string | null;
  arms: ExperimentArmDto[];
}

export interface ExperimentArmResultDto {
  armId: string;
  name: string;
  isControl: boolean;
  entered: number;
  converted: number;
  conversionRate: number;
  lift: number | null;
}

export interface ExperimentResultsDto {
  experimentId: string;
  status: 'running' | 'concluded';
  goal: ExperimentGoalDto;
  winnerArmId: string | null;
  arms: ExperimentArmResultDto[];
}

export interface FunnelContracts {
  'GET /api/funnel': { input: null; output: FunnelListDto };
  'POST /api/funnel': { input: { name: string; description?: string; tags?: string[]; attributes?: Attributes; url?: FunnelUrlInputDto | null }; output: FunnelDto };
  'GET /api/funnel/tags': { input: null; output: { keys: TagKeyInfo[]; groups: TagOptionGroup[] } };
  'GET /api/funnel/:funnelId': { input: null; output: FunnelDto };
  'PUT /api/funnel/:funnelId': {
    input: { name?: string; description?: string | null; tags?: string[]; attributes?: Attributes; url?: FunnelUrlInputDto | null };
    output: FunnelDto;
  };
  'DELETE /api/funnel/:funnelId': { input: null; output: { success: true } };
  'POST /api/funnel/:funnelId/duplicate': { input: { asArm?: boolean } | null; output: FunnelDto };
  'GET /api/funnel/:funnelId/custom-code': { input: null; output: FunnelScriptDto[] };
  'POST /api/funnel/:funnelId/custom-code': { input: FunnelScriptCreateInput; output: FunnelScriptDto };
  'PUT /api/funnel/:funnelId/custom-code': { input: FunnelScriptUpdateInput; output: FunnelScriptDto };
  // scriptId passed via ?scriptId= (defineRoute/apiCall do not send a DELETE body).
  'DELETE /api/funnel/:funnelId/custom-code': { input: null; output: { success: true } };
  'GET /api/funnel/:funnelId/experiment': { input: null; output: ExperimentDto | null };
  'POST /api/funnel/:funnelId/experiment': {
    input: { name: string; goal: ExperimentGoalDto };
    output: ExperimentDto;
  };
  'PUT /api/funnel/:funnelId/experiment': {
    input: { name?: string; goal?: ExperimentGoalDto; action?: 'start' | 'conclude'; winnerArmId?: string };
    output: ExperimentDto;
  };
  'DELETE /api/funnel/:funnelId/experiment': { input: null; output: { success: true } };
  'GET /api/funnel/:funnelId/experiment/results': { input: null; output: ExperimentResultsDto | null };
  'POST /api/funnel/:funnelId/experiment/arm': {
    input: { name: string; weight: number; targetFunnelId?: string; targetPageId?: string };
    output: ExperimentDto;
  };
  'PUT /api/funnel/:funnelId/experiment/arm': {
    input: { armId: string; name?: string; weight?: number };
    output: ExperimentDto;
  };
  // armId passed via ?armId= (defineRoute/apiCall do not send a DELETE body).
  'DELETE /api/funnel/:funnelId/experiment/arm': { input: null; output: ExperimentDto };
}
