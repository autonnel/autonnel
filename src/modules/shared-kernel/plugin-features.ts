export interface PluginFeatureDef {
  // lower.dotted id, e.g. "cloaking" or "cloaking.edit"; stored on roles as CLOAKING / CLOAKING_EDIT.
  id: string;
  label: string;
  description: string;
}

const STATE_KEY = Symbol.for('autonnel.rbac.pluginFeatures');

function state(): { defs: PluginFeatureDef[] } {
  const g = globalThis as unknown as { [k: symbol]: { defs: PluginFeatureDef[] } | undefined };
  return (g[STATE_KEY] ??= { defs: [] });
}

export function setPluginFeatures(defs: PluginFeatureDef[]): void {
  state().defs = [...defs];
}

export function getPluginFeatures(): readonly PluginFeatureDef[] {
  return state().defs;
}

export function pluginFeatureGrantKeys(): string[] {
  return state().defs.map((f) => f.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_'));
}
