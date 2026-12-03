import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button as DsButton, Card as DsCard, Badge as DsBadge } from '../primitives/ds';
import { FormInput, AlertBox } from '../primitives';
import { apiCall, ApiCallError } from '@/lib/api/client';
import type { AdsAppPlatformWire } from '@/contracts/settings';

interface AdsAppsPanelProps {
  initial: { platforms: AdsAppPlatformWire[] };
}

function connectHref(platform: string, mode?: 'relay'): string {
  const base = `/api/ads/oauth/${encodeURIComponent(platform.toLowerCase())}/authorize`;
  return mode ? `${base}?mode=relay` : base;
}

function PlatformCard({ platform }: { platform: AdsAppPlatformWire }) {
  const [hasConfig, setHasConfig] = useState(platform.hasConfig);
  const [clientIdMasked, setClientIdMasked] = useState(platform.clientIdMasked);
  const [hasDeveloperToken, setHasDeveloperToken] = useState(platform.hasDeveloperToken);
  const [connections, setConnections] = useState(platform.connections);
  const tokenCount = connections.filter((c) => c.credentialKind === 'TOKEN').length;
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [developerToken, setDeveloperToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const showForm = !hasConfig || editing;
  const isGoogle = platform.platform === 'GOOGLE';
  const isBing = platform.platform === 'BING_ADS';

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      // clientId has no "blank means keep" semantic on the server (blank/null means delete), and
      // unlike clientSecret there is never a plaintext value to prefill on Edit (the wire only
      // ever carries a masked id) -- so an untouched field must be OMITTED, not sent blank, or
      // Save silently wipes the stored client id.
      const input: Record<string, unknown> = { platform: platform.platform, clientSecret };
      if (clientId.trim().length > 0) input.clientId = clientId;
      if (isGoogle) input.developerToken = developerToken;
      const data = await apiCall('PUT /api/settings/ads', input as never);
      const updated = data.platforms.find((p) => p.platform === platform.platform);
      if (updated) {
        setHasConfig(updated.hasConfig);
        setClientIdMasked(updated.clientIdMasked);
        setHasDeveloperToken(updated.hasDeveloperToken);
        setConnections(updated.connections);
      }
      setClientId('');
      setClientSecret('');
      setDeveloperToken('');
      setEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!window.confirm(`Remove the ${platform.label} app credentials?`)) return;
    setRemoving(true);
    setError(null);
    try {
      const data = await apiCall('PUT /api/settings/ads', {
        platform: platform.platform,
        clientId: null,
        clientSecret: null,
        ...(isGoogle ? { developerToken: null } : {}),
      } as never);
      const updated = data.platforms.find((p) => p.platform === platform.platform);
      if (updated) {
        setHasConfig(updated.hasConfig);
        setClientIdMasked(updated.clientIdMasked);
        setHasDeveloperToken(updated.hasDeveloperToken);
        setConnections(updated.connections);
      }
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiCallError || err instanceof Error ? err.message : 'Remove failed');
    } finally {
      setRemoving(false);
    }
  };

  const connectBlockedReason = isBing
    ? 'OAuth connect is not supported for Bing Ads in this UI; Bing connections are token-based.'
    : !hasConfig
      ? 'Configure Client ID and Secret first.'
      : null;

  return (
    <DsCard>
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-[15px] font-semibold text-ds-ink">{platform.label}</span>
            {hasConfig && <DsBadge tone="ok">Configured</DsBadge>}
          </div>
          {!showForm && (
            <div className="flex items-center gap-2 shrink-0">
              <DsButton variant="default" onClick={() => setEditing(true)}>Edit</DsButton>
              <DsButton variant="default" onClick={handleRemove} disabled={removing}>
                {removing && <Loader2 className="h-4 w-4 animate-spin" />}
                Remove
              </DsButton>
            </div>
          )}
        </div>

        {error && <AlertBox type="error">{error}</AlertBox>}

        {isBing && (
          <AlertBox type="info">
            No hosted relay is available for Bing Ads. Bing Ads supports conversion postbacks only;
            spend and click reporting is not available.
          </AlertBox>
        )}

        {platform.relayEnabled && (
          <div>
            <DsButton
              variant="default"
              onClick={() => { window.location.href = connectHref(platform.platform, 'relay'); }}
            >
              Use our app
            </DsButton>
          </div>
        )}

        {showForm ? (
          <div className="flex flex-col gap-3">
            <FormInput
              label="Client ID"
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder={hasConfig ? `Stored: ${clientIdMasked} (leave blank to keep)` : 'OAuth app client id'}
            />
            <FormInput
              label="Client Secret"
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={hasConfig ? 'Leave blank to keep the stored secret' : 'OAuth app client secret'}
            />
            {isGoogle && (
              <FormInput
                label="Developer Token"
                type="password"
                value={developerToken}
                onChange={(e) => setDeveloperToken(e.target.value)}
                placeholder={hasDeveloperToken ? 'Leave blank to keep the stored token' : 'Optional'}
                hint="Leave blank to use the platform's built-in developer token. Fill in to override with your own."
              />
            )}
            <div className="flex items-center gap-3 pt-1">
              <DsButton variant="primary" onClick={handleSave} disabled={saving || removing}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save
              </DsButton>
              {hasConfig && editing && (
                <DsButton
                  variant="default"
                  onClick={() => { setEditing(false); setError(null); setClientId(''); setClientSecret(''); setDeveloperToken(''); }}
                  disabled={saving}
                >
                  Cancel
                </DsButton>
              )}
              {saved && <span className="text-[12.5px] text-ds-okText">Saved</span>}
            </div>
          </div>
        ) : (
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5">
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11.5px] uppercase tracking-wide text-ds-muted">Client ID</dt>
              <dd className="text-[13px] text-ds-text break-all">{clientIdMasked || '-'}</dd>
            </div>
            {isGoogle && (
              <div className="flex flex-col gap-0.5">
                <dt className="text-[11.5px] uppercase tracking-wide text-ds-muted">Developer Token</dt>
                <dd className="text-[13px] text-ds-text">{hasDeveloperToken ? 'Custom' : 'Built-in default'}</dd>
              </div>
            )}
          </dl>
        )}

        <div className="flex flex-col gap-1 pt-2 border-t border-ds-line">
          <div className="flex items-center justify-between gap-3 pt-2">
            <span className="text-[12.5px] font-medium text-ds-ink">Connected accounts</span>
            <DsButton
              variant="default"
              size="sm"
              disabled={!!connectBlockedReason}
              onClick={() => { window.location.href = connectHref(platform.platform); }}
            >
              Connect
            </DsButton>
          </div>
          {connectBlockedReason && <div className="text-[11.5px] text-ds-muted">{connectBlockedReason}</div>}
          <div className="text-[12.5px] text-ds-muted py-1">
            {connections.length === 0
              ? 'No accounts connected yet.'
              : `${connections.length} ${connections.length === 1 ? 'account' : 'accounts'} connected.`}
          </div>
          {tokenCount > 0 && (
            <div className="text-[11.5px] text-ds-muted">{tokenCount} of them conversions only (no insights sync).</div>
          )}
        </div>
      </div>
    </DsCard>
  );
}

export default function AdsAppsPanel({ initial }: AdsAppsPanelProps) {
  return (
    <div className="flex flex-col gap-5">
      {initial.platforms.map((platform) => (
        <PlatformCard key={platform.platform} platform={platform} />
      ))}
    </div>
  );
}
