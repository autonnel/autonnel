import { toolRoute } from '@/composition/mcp/rest-bridge';

export const GET = toolRoute('list_funnels');
export const POST = toolRoute('create_funnel', { status: 201 });
