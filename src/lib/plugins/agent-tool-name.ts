export function pluginToolName(pluginName: string, name: string): string {
  const slug = pluginName
    .replace(/^@[^/]+\//, '')
    .replace(/^plugin-/, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase();
  return `${slug}_${name}`;
}

// Plugin feature ids are lower.dotted; roles store them as upper snake grant keys.
export const featureGrantKey = (feature: string) => feature.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
