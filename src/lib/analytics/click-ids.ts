// Ad click id query parameters; a landing that carries one came from an ad click.
export const CLICK_ID_PARAMS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid'];

// POSIX regex for SQL, and the same rule for URLs in code: the parameter must have a value.
export const CLICK_ID_URL_PATTERN = `[?&](${CLICK_ID_PARAMS.join('|')})=[^&#]`;
const CLICK_ID_URL_RE = new RegExp(CLICK_ID_URL_PATTERN);

export function hasClickId(url: string | null | undefined): boolean {
  return !!url && CLICK_ID_URL_RE.test(url);
}
