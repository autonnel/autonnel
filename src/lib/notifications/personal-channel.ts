import { z } from 'zod';
import { deleteConfigPath, getConfig, setConfigPath } from '@/lib/config/get-config';
import { ConfigKeys } from '@/lib/config/keys';
import { decryptCredentials, encryptCredentials } from '@/lib/services/credentials-crypto';
import { isFeishuWebhookUrl, type DeliveryChannel } from '@/lib/services/notification-routing-types';
import { createLogger } from '@/lib/logger';
import type { PersonalChannelView } from '@/contracts/pages';

const log = createLogger('PersonalChannel');

export const PERSONAL_CHANNEL_PAGE = '/account/notifications';

const isHttps = (v: string) => {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
};

export const personalChannelSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), address: z.email().max(254) }),
  z.object({
    type: z.literal('feishu'),
    webhookUrl: z.string().trim().refine(isFeishuWebhookUrl, 'Use the webhook address of a Feishu or Lark custom bot (https://open.feishu.cn/open-apis/bot/v2/hook/...).'),
    secret: z.string().trim().max(200).optional().transform((v) => v || undefined),
  }),
  z.object({
    type: z.literal('slack'),
    webhookUrl: z.string().trim().refine(isHttps, 'Use the https address of a Slack incoming webhook.'),
  }),
]);

export type PersonalChannel = z.output<typeof personalChannelSchema>;

export const PERSONAL_CHANNEL_LABEL: Record<PersonalChannel['type'], string> = { email: 'Email', feishu: 'Feishu bot', slack: 'Slack' };

export function toDeliveryChannel(channel: PersonalChannel): DeliveryChannel {
  if (channel.type === 'email') return { type: 'email', recipients: [channel.address] };
  return channel;
}

const tail = (v: string) => (v.length <= 4 ? '••••' : `••••${v.slice(-4)}`);

// What the owner's own settings page may show: hook credentials keep only their last characters.
export function maskPersonalChannel(channel: PersonalChannel): PersonalChannelView {
  if (channel.type === 'email') return channel;
  if (channel.type === 'slack') return { type: 'slack', webhookUrl: tail(channel.webhookUrl) };
  return { type: 'feishu', webhookUrl: tail(channel.webhookUrl), hasSecret: Boolean(channel.secret) };
}

function decode(raw: unknown): PersonalChannel | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = personalChannelSchema.safeParse(decryptCredentials(raw));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    log.warn('personal channel not readable', { error });
    return null;
  }
}

async function readAll(): Promise<Record<string, unknown>> {
  const doc = await getConfig<Record<string, unknown>>(ConfigKeys.PERSONAL_CHANNELS.key);
  return doc && typeof doc === 'object' ? doc : {};
}

export async function getPersonalChannel(userId: string): Promise<PersonalChannel | null> {
  return decode((await readAll())[userId]);
}

export async function getPersonalChannels(userIds: string[]): Promise<Map<string, PersonalChannel>> {
  const all = await readAll();
  const out = new Map<string, PersonalChannel>();
  for (const id of userIds) {
    const channel = decode(all[id]);
    if (channel) out.set(id, channel);
  }
  return out;
}

export async function setPersonalChannel(userId: string, channel: PersonalChannel): Promise<void> {
  await setConfigPath(ConfigKeys.PERSONAL_CHANNELS.key, [userId], encryptCredentials(channel));
}

export async function clearPersonalChannel(userId: string): Promise<void> {
  await deleteConfigPath(ConfigKeys.PERSONAL_CHANNELS.key, [userId]);
}
