export const CORE_FUNNEL_TAB_IDS = ['overview', 'pages', 'analytics', 'marketing', 'experiment', 'custom-code', 'settings'] as const;
export type CoreFunnelTabId = (typeof CORE_FUNNEL_TAB_IDS)[number];
