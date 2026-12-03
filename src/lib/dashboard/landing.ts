import { getUserFeatures, FEATURES } from '@/lib/rbac';
import { getPluginSettingsPanels } from '@/lib/plugins/registry';
import { SETTINGS_NAV, WORKSPACE_NAV, firstAccessibleHref } from './nav';

export const NO_ACCESS_HREF = '/no-access';

function pluginPanelHref(granted: ReadonlySet<string>): string | null {
  const panel = granted.has(FEATURES.SETTINGS) ? getPluginSettingsPanels()[0] : undefined;
  return panel ? `/settings/plugins/${panel.id}` : null;
}

// Where a signed-in user lands when the page they asked for is not theirs to see.
export async function landingHrefFor(userId: string): Promise<string> {
  const granted = new Set<string>(await getUserFeatures(userId));
  return firstAccessibleHref(granted, [...WORKSPACE_NAV, SETTINGS_NAV]) ?? pluginPanelHref(granted) ?? NO_ACCESS_HREF;
}

export async function settingsLandingHrefFor(userId: string): Promise<string> {
  const granted = new Set<string>(await getUserFeatures(userId));
  return firstAccessibleHref(granted, [SETTINGS_NAV]) ?? pluginPanelHref(granted) ?? (await landingHrefFor(userId));
}
