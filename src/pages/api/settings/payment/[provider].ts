import type { APIRoute } from 'astro';

const GONE = JSON.stringify({
  error: 'Payment providers are now configured as accounts. Use /api/settings/payment/accounts and bind accounts to domains.',
});

const gone: APIRoute = () => new Response(GONE, { status: 410, headers: { 'content-type': 'application/json' } });

export const GET = gone;
export const PUT = gone;
export const DELETE = gone;
