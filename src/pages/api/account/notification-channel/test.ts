import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { getCache } from '@/lib/adapters/cache';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { sendAdHocEmail } from '@/composition/make-messaging';
import { dispatchToChannel } from '@/lib/services/notification-dispatcher';
import { getPersonalChannel, personalChannelSchema, toDeliveryChannel } from '@/lib/notifications/personal-channel';

const TEST_GAP_SECONDS = 10;

// Tests the method in the form when one is sent, otherwise the saved one.
export const POST = defineRoute('POST /api/account/notification-channel/test', {}, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  let channel = null;
  if (input?.channel !== undefined) {
    const parsed = personalChannelSchema.safeParse(input.channel);
    if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? 'Invalid notification method.');
    channel = parsed.data;
  } else {
    channel = await getPersonalChannel(userId);
  }
  if (!channel) throw new ApiError(400, 'Set a notification method first.');
  if (!(await getCache().acquireLock(`account:notify-test:${userId}`, TEST_GAP_SECONDS))) {
    throw new ApiError(429, `Wait ${TEST_GAP_SECONDS} seconds between tests.`);
  }
  const result = await dispatchToChannel(
    toDeliveryChannel(channel),
    {
      tenantId: getCurrentTenantId(),
      purpose: 'test',
      subject: '[Autonnel] Test notification',
      body: 'This is a test from Autonnel. Alerts from your watches and the assistant will arrive here.',
    },
    (mail) => sendAdHocEmail(mail),
  );
  return result.status === 'sent' ? { ok: true as const } : { ok: false as const, error: result.error ?? 'The test was not delivered.' };
});
