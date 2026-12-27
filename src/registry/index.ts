import { ToolRegistry } from './registry.js';
import { buildAllTools } from './tools/index.js';

export * from './types.js';
export * from './define.js';
export * from './registry.js';
export * from './json-schema.js';
export * from './matrices.js';
export * from './tool-helpers.js';
export { buildAllTools } from './tools/index.js';

/** Minimum number of searchable domain tools (in addition to the 5 always-on meta-tools). */
export const MIN_REGISTRY_TOOLS = 700;

/**
 * Build the full, deduplicated Vizpex tool registry. Throws if any tool name is
 * invalid/duplicated or if the catalogue unexpectedly drops below 700 tools.
 */
export function buildRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerAll(buildAllTools());
  const counts = registry.counts();
  if (counts.total < MIN_REGISTRY_TOOLS) {
    throw new Error(`Registry integrity check failed: expected at least ${MIN_REGISTRY_TOOLS} tools, found ${counts.total}.`);
  }
  return registry;
}

export interface RegistryDigest {
  total: number;
  searchable: number;
  always_on_excluded: number;
  domains: number;
  by_profile: Record<string, number>;
  by_side_effect: Record<string, number>;
  top_domains: Array<{ domain: string; count: number }>;
}

/** Compact, serialisable summary for diagnostics and docs tests. */
export function registryDigest(registry: ToolRegistry = buildRegistry()): RegistryDigest {
  const counts = registry.counts();
  return {
    total: counts.total,
    searchable: counts.searchable,
    always_on_excluded: counts.always_on_excluded,
    domains: Object.keys(counts.by_domain).length,
    by_profile: counts.by_profile,
    by_side_effect: counts.by_side_effect,
    top_domains: Object.entries(counts.by_domain)
      .slice(0, 15)
      .map(([domain, count]) => ({ domain, count })),
  };
}
