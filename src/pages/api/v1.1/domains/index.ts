import { toolRoute } from '@/composition/mcp/rest-bridge';

export const GET = toolRoute('list_domains');
export const POST = toolRoute('add_domain', { status: 201 });
