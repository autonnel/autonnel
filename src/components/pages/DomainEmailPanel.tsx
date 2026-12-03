import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard } from '@/components/primitives/ds';
import { FormInput, FormSelect, AlertBox } from '@/components/primitives';
import { apiCall } from '@/lib/api/client';
import type { DomainDto, DomainEmailProvider, DomainEmailTransportDto } from '@/contracts/site-config';
import { useDomainIdentity, errorText, type FieldSpec } from './domain-identity-form';

const SENDER_FIELDS: FieldSpec[] = [
  { key: 'fromEmail', label: 'From email', placeholder: 'orders@example.com', type: 'email' },
  { key: 'fromName', label: 'From name', placeholder: 'Defaults to the store name' },
  { key: 'replyTo', label: 'Reply-To', placeholder: 'support@example.com', type: 'email' },
];

type ProviderChoice = 'NONE' | DomainEmailProvider;
type CloudflareMode = 'binding' | 'rest';

interface Props {
  domain: DomainDto;
  transport: DomainEmailTransportDto;
  testRecipient: string;
}

export default function DomainEmailPanel({ domain, transport: initialTransport, testRecipient }: Props) {
  const sender = useDomainIdentity(domain);

  const [transport, setTransport] = useState(initialTransport);
  const [provider, setProvider] = useState<ProviderChoice>(initialTransport.provider ?? 'NONE');
  const [cfMode, setCfMode] = useState<CloudflareMode>(initialTransport.accountId ? 'rest' : 'binding');
  const [accountId, setAccountId] = useState(initialTransport.accountId);
  const [apiToken, setApiToken] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [sesRegion, setSesRegion] = useState(initialTransport.region);
  const [sesAccessKeyId, setSesAccessKeyId] = useState(initialTransport.accessKeyId);
  const [sesSecret, setSesSecret] = useState('');
  const [savingTransport, setSavingTransport] = useState(false);
  const [transportError, setTransportError] = useState<string | null>(null);
  const [transportSaved, setTransportSaved] = useState(false);
  const [testTo, setTestTo] = useState(testRecipient);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const saveTransport = async () => {
    setSavingTransport(true);
    setTransportError(null);
    setTransportSaved(false);
    try {
      const input =
        provider === 'NONE' ? { provider: null }
        : provider === 'RESEND' ? { provider, apiKey }
        : provider === 'SES' ? { provider, region: sesRegion, accessKeyId: sesAccessKeyId, secretAccessKey: sesSecret }
        : cfMode === 'binding' ? { provider, accountId: '', apiToken: '' }
        : { provider, accountId, apiToken };
      const saved = await apiCall('PUT /api/settings/domains/:id/email', input, { params: { id: domain.id } });
      setTransport(saved);
      setProvider(saved.provider ?? 'NONE');
      setApiToken('');
      setApiKey('');
      setSesRegion(saved.region);
      setSesAccessKeyId(saved.accessKeyId);
      setSesSecret('');
      setTransportSaved(true);
    } catch (err) {
      setTransportError(errorText(err, 'Save failed'));
    } finally {
      setSavingTransport(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiCall('POST /api/settings/domains/:id/email/test', { to: testTo }, { params: { id: domain.id } });
      setTestResult(res.ok ? { ok: true, msg: `Test email sent to ${testTo}` } : { ok: false, msg: res.error || 'Test failed' });
    } catch (err) {
      setTestResult({ ok: false, msg: errorText(err, 'Test failed') });
    } finally {
      setTesting(false);
    }
  };

  const sourceNote =
    transport.source === 'domain' ? null
    : transport.source === 'tenant' ? 'This domain has no provider of its own and sends through the shared configuration.'
    : 'No provider is set, so order and recall emails for this domain cannot be sent.';

  return (
    <div className="flex flex-col gap-5 max-w-[720px]">
      <DsCard>
        <div className="text-[13.5px] font-semibold text-ds-ink">Sender</div>
        <div className="text-[12.5px] text-ds-muted mt-1 mb-4">
          Order and recall emails for sales on this domain are sent as this identity.
        </div>
        {sender.error && <AlertBox type="error">{sender.error}</AlertBox>}
        <div className="flex flex-col gap-3">{SENDER_FIELDS.map(sender.renderField)}</div>
        {sender.saveRow}
      </DsCard>

      <DsCard>
        <div className="text-[13.5px] font-semibold text-ds-ink">Sending provider</div>
        <div className="text-[12.5px] text-ds-muted mt-1 mb-4">
          How email for this domain is delivered. The from email's domain must be verified with the provider.
        </div>
        {sourceNote && <AlertBox type="warning">{sourceNote}</AlertBox>}
        {transportError && <AlertBox type="error">{transportError}</AlertBox>}
        <div className="flex flex-col gap-3">
          <FormSelect label="Provider" value={provider} onChange={(e) => setProvider(e.target.value as ProviderChoice)}>
            <option value="NONE">{transport.source === 'domain' ? 'Remove this domain\'s provider' : 'Not set'}</option>
            <option value="CLOUDFLARE">Cloudflare Email</option>
            <option value="RESEND">Resend</option>
            <option value="SES">Amazon SES</option>
          </FormSelect>
          {provider === 'CLOUDFLARE' && (
            <>
              <FormSelect label="Transport" value={cfMode} onChange={(e) => setCfMode(e.target.value as CloudflareMode)}>
                <option value="binding">Workers binding (EMAIL)</option>
                <option value="rest">REST API</option>
              </FormSelect>
              {cfMode === 'rest' && (
                <>
                  <FormInput label="Account ID" value={accountId} onChange={(e) => setAccountId(e.target.value)} />
                  <FormInput
                    label="API token"
                    type="password"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    placeholder={transport.apiToken ? `${transport.apiToken} (leave blank to keep)` : ''}
                  />
                </>
              )}
            </>
          )}
          {provider === 'RESEND' && (
            <FormInput
              label="API key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={transport.apiKey ? `${transport.apiKey} (leave blank to keep)` : 're_...'}
            />
          )}
          {provider === 'SES' && (
            <>
              <FormInput label="Region" value={sesRegion} onChange={(e) => setSesRegion(e.target.value)} placeholder="us-east-1" />
              <FormInput label="Access key ID" value={sesAccessKeyId} onChange={(e) => setSesAccessKeyId(e.target.value)} />
              <FormInput
                label="Secret access key"
                type="password"
                value={sesSecret}
                onChange={(e) => setSesSecret(e.target.value)}
                placeholder={transport.secretAccessKey ? `${transport.secretAccessKey} (leave blank to keep)` : ''}
              />
              <div className="text-[12px] text-ds-muted">
                The IAM user needs ses:SendEmail. Verify the from address or its domain in this region; a sandboxed SES account only delivers to verified recipients.
              </div>
            </>
          )}
        </div>
        <div className="flex items-center gap-3 mt-5">
          <DsButton variant="primary" onClick={saveTransport} disabled={savingTransport || (provider === 'NONE' && transport.source !== 'domain')}>
            {savingTransport && <Loader2 className="h-4 w-4 animate-spin" />}
            Save
          </DsButton>
          {transportSaved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
        </div>
        <div className="border-t border-ds-line mt-5 pt-4 flex items-end gap-3">
          <div className="flex-1">
            <FormInput label="Send a test email to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          </div>
          <DsButton variant="default" onClick={sendTest} disabled={testing || !testTo || transport.source === 'none'}>
            {testing && <Loader2 className="h-4 w-4 animate-spin" />}
            Send test
          </DsButton>
        </div>
        {testResult && <div className="mt-3"><AlertBox type={testResult.ok ? 'success' : 'error'}>{testResult.msg}</AlertBox></div>}
      </DsCard>
    </div>
  );
}
