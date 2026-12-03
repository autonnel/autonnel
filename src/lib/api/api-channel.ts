export type ApiChannel = 'mcp' | 'rest';

// Media upload stays on REST even when REST is off: binary upload has no MCP equivalent and
// the upload_media tool points agents at it.
// Matched on the decoded path because the router decodes before it picks a route, so
// "/api/%6Dcp" reaches the MCP handler.
export function apiChannelOf(rawPathname: string): ApiChannel | null {
  let pathname = rawPathname;
  try {
    pathname = decodeURI(rawPathname);
  } catch {
    // malformed escapes: the router keeps the raw path as well
  }
  if (pathname === '/api/mcp') return 'mcp';
  if (pathname === '/api/v1.1/media/upload') return null;
  if (pathname.startsWith('/api/v1.1/')) return 'rest';
  return null;
}
