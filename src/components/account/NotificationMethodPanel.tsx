import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Input, dsFieldLabelClass } from '@/components/primitives';
import { apiCall } from '@/lib/api/client';
import type { PersonalChannelInput, PersonalChannelView } from '@/contracts/pages';

type Method = PersonalChannelInput['type'];

const METHODS: Array<{ value: Method; label: string }> = [
  { value: 'email', label: 'Email' },
  { value: 'feishu', label: 'Feishu bot' },
  { value: 'slack', label: 'Slack' },
];

const secondaryClass =
  'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] disabled:opacity-60 disabled:cursor-not-allowed';
const primaryClass =
  'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-60 disabled:cursor-not-allowed';

function describe(channel: PersonalChannelView): string {
  if (channel.type === 'email') return `Email to ${channel.address}`;
  if (channel.type === 'slack') return `Slack webhook ${channel.webhookUrl}`;
  return `Feishu bot ${channel.webhookUrl}${channel.hasSecret ? ', signed' : ''}`;
}

export default function NotificationMethodPanel({ initial }: { initial: PersonalChannelView | null }) {
  const [saved, setSaved] = useState<PersonalChannelView | null>(initial);
  const [editing, setEditing] = useState(initial === null);
  const [method, setMethod] = useState<Method>(initial?.type ?? 'feishu');
  const [address, setAddress] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const formChannel = (): PersonalChannelInput =>
    method === 'email'
      ? { type: 'email', address: address.trim() }
      : method === 'slack'
        ? { type: 'slack', webhookUrl: webhookUrl.trim() }
        : { type: 'feishu', webhookUrl: webhookUrl.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) };

  const run = async (kind: 'save' | 'test' | 'remove', action: () => Promise<void>) => {
    setBusy(kind);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const test = (channel?: PersonalChannelInput) =>
    run('test', async () => {
      const res = await apiCall('POST /api/account/notification-channel/test', channel ? { channel } : null);
      if (res.ok) setNotice('Test sent. Check that it arrived.');
      else setError(`The test failed: ${res.error}`);
    });

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void run('save', async () => {
      const res = await apiCall('PUT /api/account/notification-channel', { channel: formChannel() });
      setSaved(res.channel);
      setEditing(false);
      setWebhookUrl('');
      setSecret('');
      setNotice('Saved.');
    });
  };

  const remove = () =>
    run('remove', async () => {
      await apiCall('DELETE /api/account/notification-channel', null);
      setSaved(null);
      setEditing(true);
    });

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-[14px] font-semibold text-ds-ink">Notification method</h2>
        <p className="mt-1 text-[12.5px] text-ds-muted">
          Where alerts from your watches, goal reviews and assistant notices reach you. Your sign-in email is not used,
          because it may not be an inbox you read. Until you set a method, the assistant cannot send anything to you.
        </p>
      </div>

      {saved && !editing ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] text-ds-ink" data-testid="notification-method-saved">
            {describe(saved)}
          </p>
          <button type="button" onClick={() => void test()} disabled={busy !== null} className={secondaryClass}>
            {busy === 'test' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            Send test
          </button>
          <button
            type="button"
            onClick={() => {
              setMethod(saved.type);
              setEditing(true);
              setNotice('');
            }}
            className={secondaryClass}
          >
            Change
          </button>
          <button type="button" onClick={() => void remove()} disabled={busy !== null} className={secondaryClass}>
            Remove
          </button>
        </div>
      ) : (
        <form onSubmit={save} className="flex max-w-xl flex-col gap-4">
          <div className="flex gap-2" role="radiogroup" aria-label="Method">
            {METHODS.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={method === m.value}
                onClick={() => setMethod(m.value)}
                className={method === m.value ? primaryClass : secondaryClass}
              >
                {m.label}
              </button>
            ))}
          </div>

          {method === 'email' ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="notify-address" className={dsFieldLabelClass}>
                Email address
              </label>
              <Input id="notify-address" type="email" value={address} onChange={(e) => setAddress(e.target.value)} />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="notify-hook" className={dsFieldLabelClass}>
                  Webhook address
                </label>
                <Input
                  id="notify-hook"
                  value={webhookUrl}
                  placeholder={method === 'feishu' ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...' : 'https://hooks.slack.com/services/...'}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                />
                <p className="text-[12px] text-ds-muted">
                  {method === 'feishu'
                    ? 'In a Feishu group: Settings, Bots, Add bot, Custom bot. Copy its webhook address. Lark addresses (open.larksuite.com) work too.'
                    : 'Create an incoming webhook for a Slack channel and paste its address.'}
                </p>
              </div>
              {method === 'feishu' && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="notify-secret" className={dsFieldLabelClass}>
                    Signing secret (optional)
                  </label>
                  <Input id="notify-secret" value={secret} onChange={(e) => setSecret(e.target.value)} />
                  <p className="text-[12px] text-ds-muted">Only if the bot has signature verification turned on.</p>
                </div>
              )}
            </>
          )}

          <div className="flex gap-2">
            <button type="submit" disabled={busy !== null} className={primaryClass}>
              {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Save
            </button>
            <button type="button" onClick={() => void test(formChannel())} disabled={busy !== null} className={secondaryClass}>
              {busy === 'test' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Send test
            </button>
            {saved && (
              <button type="button" onClick={() => setEditing(false)} className={secondaryClass}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {notice && <p className="text-[12.5px] text-ds-ink">{notice}</p>}
      {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}
    </div>
  );
}
