import { describe, it, expect } from 'vitest';
import { FEATURES, FEATURE_LABELS, FEATURE_DESCRIPTIONS, toGrantKey, fromGrantKey, grantsToFeatureIds, type FeatureId } from './config';
import { StaticFeatureCatalog } from '@/modules/identity/infra/feature-catalog';

const ALL = Object.values(FEATURES) as FeatureId[];

describe('rbac grant keys', () => {
  it('every dashboard feature maps to a key the identity catalog accepts', () => {
    const catalog = new StaticFeatureCatalog().allKeys();
    const missing = ALL.filter((f) => !catalog.has(toGrantKey(f)));
    expect(missing).toEqual([]);
  });

  it('round-trips every feature through its grant key', () => {
    for (const f of ALL) expect(fromGrantKey(toGrantKey(f))).toBe(f);
  });

  it('converts stored grants back to dashboard ids and drops unknown keys', () => {
    expect(toGrantKey('settings.domains')).toBe('SETTINGS_DOMAINS');
    expect(grantsToFeatureIds(['SETTINGS_DOMAINS', 'MARKETING', 'OVERVIEW', 'FUNNELS_EDIT'])).toEqual([
      'settings.domains',
      'marketing',
      'overview',
    ]);
  });

  it('defines the audit log feature', () => {
    expect(FEATURES.SETTINGS_AUDIT).toBe('settings.audit');
    expect(FEATURE_LABELS[FEATURES.SETTINGS_AUDIT]).toBe('Settings: Audit log');
    expect(FEATURE_DESCRIPTIONS[FEATURES.SETTINGS_AUDIT]).toBe('View the audit log of changes made in the admin');
    expect(new StaticFeatureCatalog().allKeys().has('SETTINGS_AUDIT')).toBe(true);
  });
});
