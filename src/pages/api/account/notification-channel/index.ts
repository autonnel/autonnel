import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import {
  clearPersonalChannel,
  getPersonalChannel,
  maskPersonalChannel,
  personalChannelSchema,
  setPersonalChannel,
} from '@/lib/notifications/personal-channel';

export const GET = defineRoute('GET /api/account/notification-channel', {}, async ({ request }) => {
  const channel = await getPersonalChannel(requireSessionUser(request));
  return { channel: channel ? maskPersonalChannel(channel) : null };
});

export const PUT = defineRoute('PUT /api/account/notification-channel', {}, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  const parsed = personalChannelSchema.safeParse(input?.channel);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? 'Invalid notification method.');
  await setPersonalChannel(userId, parsed.data);
  return { channel: maskPersonalChannel(parsed.data) };
});

export const DELETE = defineRoute('DELETE /api/account/notification-channel', {}, async ({ request }) => {
  await clearPersonalChannel(requireSessionUser(request));
  return { channel: null };
});
