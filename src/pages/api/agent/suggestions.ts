import type { APIRoute } from 'astro';
import { handleGetSuggestion } from '@/lib/agent/goals/api';
import { suggestionFor } from '@/lib/agent/goals/suggestions';
import { featureDenial } from '@/lib/api/feature-denial';
import { currentViewer, makeSuggestionViewerDeps } from '@/composition/agent-suggestions-deps';

export const GET: APIRoute = async () => {
  const denied = featureDenial('AGENT_WATCHES', 'PAGES');
  if (denied) return denied;
  return handleGetSuggestion(async () => suggestionFor(await currentViewer(), makeSuggestionViewerDeps()));
};
