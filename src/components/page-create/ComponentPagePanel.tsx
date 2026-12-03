import React, { useEffect, useState } from 'react';
import { Loader2, ArrowLeft, LayoutTemplate, Trash2 } from 'lucide-react';
import { getTemplatesBySection, type TemplateDescriptor } from '@/lib/templates';
import { cn } from '@/lib/utils';
import { SECTION_META, slugifyName, randomSlugSuffix, applySlugSuffix, pageUrlHint, type PanelProps } from './shared';
import DomainMultiSelect, { useCreateDomainSelection } from '@/components/pages/DomainMultiSelect';
import { apiCall, ApiCallError } from '@/lib/api/client';
import { PAGE_NAME_MAX, PAGE_SLUG_MAX, type PageTypeInput, type PageTemplateSummaryDto } from '@/contracts/pages';
import { Input, dsFieldLabelClass, dsFieldHintClass } from '@/components/primitives';
import MarketplaceSection from './MarketplaceSection';

const FIELD_LABEL = dsFieldLabelClass;
const FIELD_HINT = dsFieldHintClass;
const SAVED_PREFIX = 'custom:';

function savedSubtitle(t: PageTemplateSummaryDto): string {
  const date = new Date(t.createdAt).toLocaleDateString();
  return t.createdBy ? `Saved by ${t.createdBy} · ${date}` : `Saved ${date}`;
}

function toDescriptor(t: PageTemplateSummaryDto): TemplateDescriptor {
  return {
    value: t.key,
    label: t.name,
    subtitle: savedSubtitle(t),
    section: 'funnel',
    thumbnail: null,
    defaultPageType: t.pageType as TemplateDescriptor['defaultPageType'],
    defaultSlug: t.defaultSlug ?? slugifyName(t.name),
    generator: () => ({ root: { props: {} }, content: [] }),
  };
}

function useSavedTemplates() {
  const [saved, setSaved] = useState<TemplateDescriptor[]>([]);
  const [canDelete, setCanDelete] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    apiCall('GET /api/page-templates', null)
      .then((res) => {
        if (!alive) return;
        setSaved(res.templates.map(toDescriptor));
        setCanDelete(res.canDelete);
      })
      .catch(() => alive && setError('Could not load saved templates'));
    return () => {
      alive = false;
    };
  }, []);
  const remove = async (t: TemplateDescriptor) => {
    if (!window.confirm(`Delete template "${t.label}"? Pages created from it are not affected.`)) return;
    try {
      await apiCall('DELETE /api/page-templates/:templateId', null, {
        params: { templateId: t.value.slice(SAVED_PREFIX.length) },
      });
      setSaved((list) => list.filter((x) => x.value !== t.value));
      setError('');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Failed to delete template');
    }
  };
  return { saved, canDelete, error, remove };
}

export default function ComponentPagePanel({
  onCancel,
  onBack,
  onCreated,
  redirectAfterCreate,
  defaultPageType,
}: PanelProps) {
  const [isCreating, setIsCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [slugSuffix] = useState(() => randomSlugSuffix());
  const domainSelection = useCreateDomainSelection();
  const savedTemplates = useSavedTemplates();
  const [step, setStep] = useState<'template' | 'details'>('template');

  const [newPage, setNewPage] = useState({
    name: '',
    slug: '',
    type: defaultPageType || 'CUSTOM',
    templateType: '',
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPage.name || !newPage.slug) return;
    setIsCreating(true);
    setErrorMessage('');

    try {
      const source = newPage.templateType.startsWith(SAVED_PREFIX)
        ? { templateId: newPage.templateType.slice(SAVED_PREFIX.length) }
        : { templateName: newPage.templateType };
      const page = await apiCall('POST /api/page', {
        name: newPage.name,
        slug: newPage.slug,
        type: newPage.type.toLowerCase() as PageTypeInput,
        editorType: 'PUCK',
        ...source,
        domainIds: domainSelection.requestValue,
        defaultDomainId: domainSelection.defaultRequestValue,
      });
      onCreated(page);
      if (redirectAfterCreate) {
        window.location.href = `/page/${page.id}`;
      }
    } catch (err) {
      setErrorMessage(
        err instanceof ApiCallError ? err.message : 'Failed to create page. Please check your network and try again.',
      );
    } finally {
      setIsCreating(false);
    }
  };

  const templates = [
    ...savedTemplates.saved,
    ...(['funnel', 'store', 'utility'] as const).flatMap((section) => getTemplatesBySection(section)),
  ];
  const selectedTemplate = templates.find((t) => t.value === newPage.templateType) ?? null;

  const selectTemplate = (t: TemplateDescriptor) =>
    setNewPage({
      ...newPage,
      templateType: t.value,
      type: t.defaultPageType,
      name: t.label,
      slug: applySlugSuffix(t.defaultSlug ?? t.value.toLowerCase().replace(/_/g, '-'), slugSuffix),
    });

  const templateCard = (t: TemplateDescriptor, testSection: string) => (
    <button
      key={t.value}
      type="button"
      data-testid={`template-card-${testSection}`}
      aria-pressed={newPage.templateType === t.value}
      onClick={() => selectTemplate(t)}
      onDoubleClick={() => {
        selectTemplate(t);
        setStep('details');
      }}
      className={cn(
        'w-full rounded-[10px] border bg-ds-card transition-all cursor-pointer overflow-hidden text-left',
        newPage.templateType === t.value ? 'border-ds-ink ring-2 ring-ds-ink/15' : 'border-ds-line hover:border-ds-slate',
      )}
    >
      <TemplateThumb template={t} />
      <div className="p-2.5">
        <div className="text-[12.5px] font-medium text-ds-ink line-clamp-1">{t.label}</div>
        <div className="text-[11.5px] text-ds-muted mt-0.5 line-clamp-2">{t.subtitle}</div>
      </div>
    </button>
  );

  const header = (title: string, back: () => void) => (
    <div className="flex items-center gap-3 mb-5">
      <button
        type="button"
        data-testid="panel-back"
        onClick={back}
        className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-[7px] text-ds-slate hover:text-ds-ink hover:bg-ds-surface2"
        aria-label="Back"
      >
        <ArrowLeft className="h-4 w-4" />
      </button>
      <h2 className="text-[14px] font-semibold text-ds-ink">{title}</h2>
    </div>
  );

  const cancelButton = (
    <button
      type="button"
      onClick={onCancel}
      className="inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]"
    >
      Cancel
    </button>
  );

  const primaryButtonClass =
    'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-60 disabled:cursor-not-allowed';

  if (step === 'template' || !selectedTemplate) {
    return (
      <div data-testid="component-page-panel">
        {header('Choose Template', onBack)}
        {(savedTemplates.saved.length > 0 || savedTemplates.error) && (
          <div className="mb-6">
            <div className="mb-3">
              <h3 className="text-[13px] font-semibold text-ds-ink">
                Saved templates <span className="text-ds-muted font-normal">({savedTemplates.saved.length})</span>
              </h3>
              <p className="text-[11.5px] text-ds-muted mt-0.5">Saved from your own pages</p>
            </div>
            {savedTemplates.error && (
              <p className="text-[12px] text-[#B91C1C] mb-3">{savedTemplates.error}</p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {savedTemplates.saved.map((t) => (
                <div key={t.value} className="relative">
                  {templateCard(t, 'saved')}
                  {savedTemplates.canDelete && (
                    <button
                      type="button"
                      aria-label="Delete template"
                      onClick={() => void savedTemplates.remove(t)}
                      className="absolute top-2 right-2 inline-flex items-center justify-center w-7 h-7 rounded-[7px] bg-ds-card/90 border border-ds-line text-ds-slate hover:text-[#B91C1C]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {(['funnel', 'store', 'utility'] as const).map((section) => {
          const sectionTemplates = getTemplatesBySection(section);
          if (sectionTemplates.length === 0) return null;
          const meta = SECTION_META[section];
          return (
            <div key={section} className="mb-6 last:mb-0">
              <div className="mb-3">
                <h3 className="text-[13px] font-semibold text-ds-ink">
                  {meta.title} <span className="text-ds-muted font-normal">({sectionTemplates.length})</span>
                </h3>
                <p className="text-[11.5px] text-ds-muted mt-0.5">{meta.subtitle}</p>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {sectionTemplates.map((t: TemplateDescriptor) => templateCard(t, section))}
              </div>
            </div>
          );
        })}

        <MarketplaceSection />

        <div className="sticky -bottom-6 z-20 -mx-6 -mb-6 mt-6 px-6 py-4 bg-ds-card border-t border-ds-line flex items-center justify-end gap-2">
          <span className="mr-auto text-[12.5px] text-ds-muted truncate" data-testid="selected-template">
            {selectedTemplate ? (
              <>Selected: <span className="text-ds-ink font-medium">{selectedTemplate.label}</span></>
            ) : (
              'Select a template to continue'
            )}
          </span>
          {cancelButton}
          <button
            type="button"
            data-testid="template-continue"
            disabled={!selectedTemplate}
            onClick={() => setStep('details')}
            className={primaryButtonClass}
          >
            Continue
          </button>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="component-page-panel">
      {header('Page Details', () => setStep('template'))}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)] gap-6">
        <div className="hidden md:block">
          <div className="rounded-[10px] border border-ds-line overflow-hidden">
            <TemplateThumb template={selectedTemplate} />
            <div className="p-2.5">
              <div className="text-[12.5px] font-medium text-ds-ink line-clamp-1">{selectedTemplate.label}</div>
              <div className="text-[11.5px] text-ds-muted mt-0.5 line-clamp-3">{selectedTemplate.subtitle}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStep('template')}
            className="mt-2 text-[12.5px] text-ds-accent hover:underline"
          >
            Change template
          </button>
        </div>

        <div className="flex flex-col gap-4 min-w-0">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="puck-page-name" className={FIELD_LABEL}>
              Page Name
            </label>
            <Input
              id="puck-page-name"
              type="text"
              value={newPage.name}
              maxLength={PAGE_NAME_MAX}
              onChange={(e) => {
                const name = e.target.value;
                setNewPage({ ...newPage, name, slug: applySlugSuffix(slugifyName(name), slugSuffix) });
              }}
              placeholder="My Landing Page"
              required
              autoFocus
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="puck-page-slug" className={FIELD_LABEL}>
              Slug
            </label>
            <Input
              id="puck-page-slug"
              type="text"
              value={newPage.slug}
              maxLength={PAGE_SLUG_MAX}
              onChange={(e) => {
                const val = e.target.value.toLowerCase();
                if (val === '/' || val === '') {
                  setNewPage({ ...newPage, slug: val });
                } else {
                  setNewPage({ ...newPage, slug: val.replace(/[^a-z0-9-]/g, '-') });
                }
              }}
              placeholder="my-landing-page or / for homepage"
              required
            />
            <span className={FIELD_HINT}>{pageUrlHint(newPage.slug, domainSelection.host)}</span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Domains</span>
            <DomainMultiSelect
              domains={domainSelection.domains}
              loaded={domainSelection.loaded}
              failed={domainSelection.failed}
              value={domainSelection.selected}
              onChange={domainSelection.setSelected}
              defaultId={domainSelection.defaultId}
              onDefaultChange={domainSelection.setDefaultId}
            />
          </div>

          {errorMessage && (
            <div className="text-[12.5px] text-[#B91C1C] bg-[rgba(220,38,38,0.06)] border border-[rgba(220,38,38,0.2)] rounded-[6px] px-3 py-2">
              {errorMessage}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            {cancelButton}
            <button type="submit" disabled={isCreating} className={primaryButtonClass}>
              {isCreating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Page
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function TemplateThumb({ template }: { template: TemplateDescriptor }) {
  return (
    <div className="aspect-[4/5] bg-ds-surface2 flex items-center justify-center overflow-hidden">
      {template.thumbnail ? (
        <img src={template.thumbnail} alt={template.label} className="w-full h-full object-cover object-top" loading="lazy" />
      ) : template.value.startsWith(SAVED_PREFIX) ? (
        <div className="flex flex-col items-center gap-1 text-ds-faint" aria-hidden="true">
          <span className="text-[32px] font-semibold leading-none">{template.label.charAt(0).toUpperCase()}</span>
          <span className="text-[10.5px] uppercase tracking-wide">{template.defaultPageType}</span>
        </div>
      ) : (
        <LayoutTemplate className="w-10 h-10 text-ds-faint" aria-hidden="true" />
      )}
    </div>
  );
}
