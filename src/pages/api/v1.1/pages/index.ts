import { toolRoute } from '@/composition/mcp/rest-bridge';

export const GET = toolRoute('list_pages');
export const POST = toolRoute('create_page', { status: 201 });
