import React, { useState } from 'react';
import qrcode from 'qrcode-generator';
import { Loader2 } from 'lucide-react';
import { Input, dsFieldLabelClass } from '@/components/primitives';
import { apiCall } from '@/lib/api/client';

interface AuthenticatorPanelProps {
  enrolled: boolean;
  enrolledAt: string | null;
}

const secondaryClass =
  'inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]';
const primaryClass =
  'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-60 disabled:cursor-not-allowed';

function qrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export default function AuthenticatorPanel({ enrolled, enrolledAt }: AuthenticatorPanelProps) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [currentCode, setCurrentCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const replacing = enrolled;

  const start = async () => {
    setError('');
    try {
      setSetup(await apiCall('POST /api/account/totp/secret', null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start setup');
    }
  };

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setup) return;
    setBusy(true);
    setError('');
    try {
      await apiCall(
        'POST /api/account/totp',
        replacing ? { secret: setup.secret, code, currentCode } : { secret: setup.secret, code },
      );
      setDone(true);
      setSetup(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the authenticator');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-[14px] font-semibold text-ds-ink">Authenticator app</h2>
        <p className="mt-1 text-[12.5px] text-ds-muted">
          Unlocking a locked page needs a 6-digit code from an authenticator app on your phone (Google Authenticator,
          Microsoft Authenticator, 1Password and similar). Agents using the API or your browser cannot read it.
        </p>
      </div>
      {done ? (
        <p className="text-[13px] text-ds-ink">Authenticator saved.</p>
      ) : enrolled && !setup ? (
        <div className="flex items-center gap-3">
          <p className="text-[13px] text-ds-ink">
            {`Set up${enrolledAt ? ` ${enrolledAt.slice(0, 10)}` : ''}.`}
          </p>
          <button type="button" onClick={start} className={secondaryClass}>
            Replace
          </button>
        </div>
      ) : !setup ? (
        <div>
          <button type="button" onClick={start} className={primaryClass}>
            Set up authenticator
          </button>
        </div>
      ) : (
        <form onSubmit={confirm} className="flex flex-col gap-4">
          <p className="text-[12.5px] text-ds-muted">Scan this code with the app, or enter the key by hand.</p>
          <div className="h-44 w-44" dangerouslySetInnerHTML={{ __html: qrSvg(setup.otpauthUrl) }} />
          <code className="break-all font-ds-mono text-[12.5px] text-ds-ink">{setup.secret}</code>
          {replacing && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="totp-current" className={dsFieldLabelClass}>
                Code from your current app
              </label>
              <Input id="totp-current" value={currentCode} inputMode="numeric" onChange={(e) => setCurrentCode(e.target.value)} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="totp-code" className={dsFieldLabelClass}>
              Code from the app
            </label>
            <Input id="totp-code" value={code} inputMode="numeric" autoComplete="one-time-code" onChange={(e) => setCode(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primaryClass}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Confirm
            </button>
            <button type="button" onClick={() => setSetup(null)} className={secondaryClass}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}
    </div>
  );
}
