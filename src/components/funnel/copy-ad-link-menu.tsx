import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/DropdownMenu';
import { AD_LINK_PLATFORMS, buildAdLink, type AdLinkPlatform } from '@/lib/analytics/ad-link';

interface Props {
  url: string;
  compact?: boolean;
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  }
}

export default function CopyAdLinkMenu({ url, compact = false }: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(
    async (label: string, platform: AdLinkPlatform | null) => {
      const link = platform ? buildAdLink(url, platform) : url;
      if (!(await writeClipboard(link))) return;
      setCopied(label);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 2000);
    },
    [url],
  );

  const trigger = compact ? (
    <button
      type="button"
      title={copied ? `Copied ${copied} link` : 'Copy ad link'}
      aria-label="Copy ad link"
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center justify-center h-6 w-6 shrink-0 rounded-[6px] text-ds-muted hover:text-ds-ink hover:bg-ds-card border border-transparent hover:border-ds-line transition-colors"
    >
      {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
    </button>
  ) : (
    <button
      type="button"
      className="inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] gap-1.5 bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]"
    >
      {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      {copied ? `Copied ${copied} link` : 'Copy ad link'}
      <ChevronDown className="w-3.5 h-3.5 text-ds-muted" aria-hidden="true" />
    </button>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel className="text-[11.5px] font-medium text-ds-muted">
          Link with campaign / ad set / ad id macros
        </DropdownMenuLabel>
        {AD_LINK_PLATFORMS.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => void copy(p.label, p.id)}>
            {p.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copy('plain', null)}>Plain link</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
