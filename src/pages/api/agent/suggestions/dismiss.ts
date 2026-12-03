import type { APIRoute } from 'astro';
import { handleDismissSuggestion } from '@/lib/agent/goals/api';
import { dismissSuggestion } from '@/lib/agent/goals/suggestions';
import { featureDenial } from '@/lib/api/feature-denial';
import { currentViewer, makeSuggestionViewerDeps } from '@/composition/agent-suggestions-deps';

export const POST: APIRoute = async () => {
  const denied = featureDenial('AGENT_WATCHES', 'PAGES');
  if (denied) return denied;
  return handleDismissSuggestion(async () => dismissSuggestion(await currentViewer(), makeSuggestionViewerDeps()));
};
