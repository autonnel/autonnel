import { getConfig, setConfig } from '@/lib/config/get-config';
import { ConfigKeys } from '@/lib/config/keys';
import { decryptCredentials, encryptCredentials } from '@/lib/services/credentials-crypto';
import { recordAudit } from '@/lib/audit/record';

const SECRET_PATTERN = /^[0-9a-f]{64}$/;

function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function store(secret: string): Promise<string> {
  await setConfig(ConfigKeys.AGENT_PROBE_SECRET.key, encryptCredentials({ secret }));
  return secret;
}

export async function readProbeSecret(): Promise<string | null> {
  const raw = await getConfig<string>(ConfigKeys.AGENT_PROBE_SECRET.key);
  if (typeof raw !== 'string' || !raw) return null;
  const { secret } = decryptCredentials<{ secret?: unknown }>(raw);
  return typeof secret === 'string' && SECRET_PATTERN.test(secret) ? secret : null;
}

export async function getProbeSecret(): Promise<string> {
  return (await readProbeSecret()) ?? store(newSecret());
}

export async function rotateProbeSecret(): Promise<string> {
  const secret = await store(newSecret());
  recordAudit({
    action: 'agent.probe_key_rotated',
    entityType: 'agent_settings',
    entityId: 'probe-key',
    entityLabel: 'Probe key',
    summary: 'Rotated the probe key',
  });
  return secret;
}
