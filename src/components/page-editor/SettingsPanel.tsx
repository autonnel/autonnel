import { Button as DsButton } from '../primitives/ds';
import { Input, Textarea, dsFieldLabelClass, dsFieldHintClass, dsFieldErrorTextClass } from '@/components/primitives';
import { cn } from '@/lib/utils';
import type { SettingsPanelProps } from './types';
import { PAGE_NAME_MAX, PAGE_SLUG_MAX, type PageAttachedDomainDto, type PageDomainDto } from '@/contracts/pages';
import DomainMultiSelect from '@/components/pages/DomainMultiSelect';

// Validation errors from PUT /api/page/:pageId carry user-facing copy; route them to the field they concern.
export function classifySettingsSaveError(
  status: number,
  message: string,
): { field: 'slug' | 'domains'; message: string } | null {
  if (status !== 400 && status !== 409) return null;
  if (/^Slug "[^"]*" is already used on /.test(message) || message === 'Slug is required') return { field: 'slug', message };
  if (/must be on every domain/.test(message) || message === 'Default domain must be one of the page domains') {
    return { field: 'domains', message };
  }
  return null;
}

export interface SavedSlugDomains {
  slug: string;
  domainIds: string[];
  defaultDomainId: string | null;
}

// Each field is sent only when it differs from the last saved state, so a settings save does not
// overwrite attach/detach done elsewhere (Domains tab) while the editor was open.
// `defaultDomainId` is the effective default shown in the form (see pickDefaultDomain).
export function slugAndDomainsPatch(
  slug: string,
  domainIds: string[],
  defaultDomainId: string | null,
  saved: SavedSlugDomains,
): { slug?: string; domainIds?: string[]; defaultDomainId?: string } {
  const sameDomains =
    domainIds.length === saved.domainIds.length && domainIds.every((id) => saved.domainIds.includes(id));
  const sendDefault = defaultDomainId !== null && defaultDomainId !== saved.defaultDomainId;
  return {
    ...(slug === saved.slug ? {} : { slug }),
    ...(sameDomains ? {} : { domainIds }),
    ...(sendDefault ? { defaultDomainId } : {}),
  };
}

export function savedFromDomains(slug: string, domains: PageAttachedDomainDto[]): SavedSlugDomains {
  return { slug, domainIds: domains.map((d) => d.id), defaultDomainId: domains.find((d) => d.isDefault)?.id ?? null };
}

// Same order the server uses to pick a page host: default domain, then primary, then attach order.
export function orderedHosts(domains: Array<PageDomainDto & { isDefault?: boolean }>): string[] {
  const rank = (d: { isPrimary: boolean; isDefault?: boolean }) => (d.isDefault ? 0 : d.isPrimary ? 1 : 2);
  return domains
    .map((d, i) => ({ d, i }))
    .sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i)
    .map(({ d }) => d.host);
}

export function SettingsPanel(props: SettingsPanelProps) {
  const {
    pageName, setPageName, slug, setSlug, slugError, setSlugError,
    availableDomains, domainIds, setDomainIds, domainError,
    defaultDomainId, setDefaultDomainId, savedDefaultDomainId,
    meta, setMeta, showCustomScripts, headContent, setHeadContent,
    bodyScripts, setBodyScripts, settingsSaveState, onSave,
  } = props;

  return (
    <div className="h-full overflow-auto bg-ds-app">
      <div className="px-5 py-4 flex flex-col gap-4">
        <div>
          <label className={dsFieldLabelClass}>Page name</label>
          <Input
            type="text"
            value={pageName}
            maxLength={PAGE_NAME_MAX}
            onChange={(e) => setPageName(e.target.value)}
            placeholder="Enter page name..."
            className="w-full"
          />
          <p className={dsFieldHintClass}>Display name for this page in the admin panel.</p>
        </div>

        <div>
          <label className={dsFieldLabelClass}>Slug</label>
          <Input
            type="text"
            value={slug}
            maxLength={PAGE_SLUG_MAX}
            onChange={(e) => {
              const val = e.target.value.toLowerCase();
              if (val === '/' || val === '') setSlug(val);
              else setSlug(val.replace(/[^a-z0-9-]/g, '-'));
              setSlugError('');
            }}
            placeholder="e.g. checkout, thank-you"
            className={cn('w-full', slugError && 'border-ds-bad focus:border-ds-bad focus:ring-ds-bad/25')}
          />
          {slugError && <p className={dsFieldErrorTextClass}>{slugError}</p>}
          <p className={dsFieldHintClass}>
            URL path for this page. Use "/" for homepage. Only lowercase letters, numbers and hyphens allowed.
          </p>
        </div>

        <div>
          <label className={dsFieldLabelClass}>Domains</label>
          <DomainMultiSelect
            domains={availableDomains}
            value={domainIds}
            onChange={setDomainIds}
            defaultId={defaultDomainId}
            onDefaultChange={setDefaultDomainId}
          />
          {savedDefaultDomainId && defaultDomainId && defaultDomainId !== savedDefaultDomainId && (
            <p className={dsFieldHintClass} data-testid="default-domain-note">Existing images stay on the previous domain's storage.</p>
          )}
          {domainError && <p className={dsFieldErrorTextClass} data-testid="settings-domain-error">{domainError}</p>}
          <p className={dsFieldHintClass}>
            The page is served only on the domains checked here. The slug must be free on each of them.
            New uploads for this page go to the default domain's storage.
          </p>
        </div>

        <div>
          <label className={dsFieldLabelClass}>Page title</label>
          <Input
            type="text"
            value={meta.title || ''}
            onChange={(e) => setMeta({ ...meta, title: e.target.value })}
            placeholder="Enter page title..."
            className="w-full"
          />
          <p className={dsFieldHintClass}>Displayed in browser tab and search results.</p>
        </div>

        <div>
          <label className={dsFieldLabelClass}>Meta description</label>
          <Textarea
            value={meta.description || ''}
            onChange={(e) => setMeta({ ...meta, description: e.target.value })}
            placeholder="Enter meta description for SEO..."
            rows={3}
            className="w-full resize-y"
          />
          <p className={dsFieldHintClass}>{(meta.description || '').length}/160 characters recommended.</p>
        </div>

        {showCustomScripts && (
          <>
            <div>
              <label className={dsFieldLabelClass}>Head scripts</label>
              <Textarea
                value={headContent}
                onChange={(e) => setHeadContent(e.target.value)}
                placeholder={'<script src="https://example.com/analytics.js"></script>\n<meta name="custom" content="value">'}
                rows={5}
                spellCheck={false}
                className="w-full resize-y font-ds-mono"
              />
              <p className={dsFieldHintClass}>
                Custom HTML injected into &lt;head&gt;. Useful for analytics, custom meta tags or external stylesheets.
              </p>
            </div>
            <div>
              <label className={dsFieldLabelClass}>Body end scripts</label>
              <Textarea
                value={bodyScripts}
                onChange={(e) => setBodyScripts(e.target.value)}
                placeholder={'<script>\n  // Custom JavaScript here\n  console.log("page loaded");\n</script>'}
                rows={5}
                spellCheck={false}
                className="w-full resize-y font-ds-mono"
              />
              <p className={dsFieldHintClass}>
                Custom scripts injected before &lt;/body&gt;. Runs after page content loads.
              </p>
            </div>
          </>
        )}

        <div className="flex justify-end pt-1">
          <DsButton
            variant="primary"
            onClick={onSave}
            disabled={settingsSaveState === 'saving'}
          >
            {settingsSaveState === 'saving' ? 'Saving...' : settingsSaveState === 'saved' ? 'Saved' : 'Save settings'}
          </DsButton>
        </div>
      </div>
    </div>
  );
}
