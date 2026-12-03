import { toolRoute } from '@/composition/mcp/rest-bridge';

export const GET = toolRoute('get_domain_settings');
export const PATCH = toolRoute('update_domain');
export const DELETE = toolRoute('remove_domain');
