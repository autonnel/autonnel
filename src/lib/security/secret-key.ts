// Field names whose values are secrets: masked on confirmation cards and redacted in the audit log.
// Names are split into words (camelCase, snake_case, kebab-case) so a secret word anywhere counts.
const SECRET_WORDS = new Set(['secret', 'secrets', 'password', 'passwd', 'passphrase', 'token', 'credential', 'credentials', 'totp', 'apikey']);
const KEY_PREFIXES = new Set(['api', 'access', 'private', 'signing', 'encryption', 'master', 'account', 'consumer']);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSecretKey(name: string): boolean {
  const parts = words(name);
  return parts.some(
    (word, i) => SECRET_WORDS.has(word) || (KEY_PREFIXES.has(word) && parts[i + 1] === 'key' && parts[i + 2] !== 'id'),
  );
}

// Webhook URLs carry their credential in the URL itself (Slack, Feishu, Discord), so the whole value is secret.
export function isHookUrlKey(name: string): boolean {
  const parts = words(name);
  return parts.some((w) => w.startsWith('webhook')) || (parts.includes('hook') && parts.some((w) => w === 'url' || w === 'uri'));
}
