import type { CapabilityProfile } from '../config.js';
import { describeSchemaArgs } from './json-schema.js';
import { TOOL_NAME_PATTERN } from './define.js';
import type {
  RegistryCounts,
  RegistryLike,
  ToolDefinition,
  ToolSearchQuery,
  ToolSearchResult,
  ToolSideEffect,
  ToolSummary,
} from './types.js';

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[._-]+/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

interface IndexedTool {
  tool: ToolDefinition;
  nameTokens: string[];
  titleTokens: string[];
  tagTokens: string[];
  summaryTokens: string[];
  nameLower: string;
}

function indexTool(tool: ToolDefinition): IndexedTool {
  return {
    tool,
    nameTokens: tokenize(tool.name.replace(/^vizpex\./, '')),
    titleTokens: tokenize(`${tool.title} ${tool.category}`),
    tagTokens: tokenize(tool.tags.join(' ')),
    summaryTokens: tokenize(`${tool.summary} ${tool.description}`),
    nameLower: tool.name.toLowerCase(),
  };
}

function summarize(tool: ToolDefinition, includeSchema: boolean): ToolSummary {
  const args = describeSchemaArgs(tool.input_schema);
  return {
    name: tool.name,
    title: tool.title,
    summary: tool.summary,
    domain: tool.domain,
    category: tool.category,
    profile: tool.profile,
    side_effect: tool.side_effect,
    tags: tool.tags,
    required_args: args.required,
    optional_args: args.optional,
    ...(tool.estimated_seconds !== undefined ? { estimated_seconds: tool.estimated_seconds } : {}),
    ...(includeSchema ? { input_schema: tool.input_schema } : {}),
  };
}

/**
 * In-memory tool registry: enforces unique `vizpex.<domain>.<action>` names,
 * capability profiles and ranked search over the whole catalogue.
 */
export class ToolRegistry implements RegistryLike {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly index = new Map<string, IndexedTool>();

  register(tool: ToolDefinition): void {
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(`Tool "${tool.name}" does not match the vizpex.<domain>.<action> naming contract.`);
    }
    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate tool registration: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
    this.index.set(tool.name, indexTool(tool));
  }

  registerAll(tools: ToolDefinition[]): void {
    for (const item of tools) this.register(item);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /** Resolve a tool by full name or by an un-prefixed/partial alias (`clip.add`). */
  resolve(nameOrAlias: string): ToolDefinition | undefined {
    const candidate = nameOrAlias.trim();
    if (this.tools.has(candidate)) return this.tools.get(candidate);
    if (!candidate.startsWith('vizpex.') && this.tools.has(`vizpex.${candidate}`)) return this.tools.get(`vizpex.${candidate}`);
    return undefined;
  }

  list(options: { includeHidden?: boolean } = {}): ToolDefinition[] {
    const all = [...this.tools.values()];
    return options.includeHidden ? all : all.filter((item) => !item.hidden);
  }

  domains(): string[] {
    return [...new Set(this.list().map((item) => item.domain))].sort();
  }

  counts(): RegistryCounts {
    const byProfile: Record<CapabilityProfile, number> = { readonly: 0, editor: 0, admin: 0 };
    const byDomain: Record<string, number> = {};
    const bySideEffect: Record<ToolSideEffect, number> = { none: 0, filesystem: 0, project: 0 };
    const byCategory: Record<string, number> = {};
    let searchable = 0;
    for (const item of this.tools.values()) {
      byProfile[item.profile] += 1;
      byDomain[item.domain] = (byDomain[item.domain] ?? 0) + 1;
      bySideEffect[item.side_effect] += 1;
      byCategory[item.category] = (byCategory[item.category] ?? 0) + 1;
      if (!item.hidden) searchable += 1;
    }
    return {
      total: this.tools.size,
      searchable,
      always_on_excluded: 5,
      by_profile: byProfile,
      by_domain: Object.fromEntries(Object.entries(byDomain).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
      by_side_effect: bySideEffect,
      by_category: Object.fromEntries(Object.entries(byCategory).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    };
  }

  search(query: ToolSearchQuery = {}): ToolSearchResult {
    const rawQuery = (query.query ?? '').trim();
    const terms = tokenize(rawQuery);
    const limit = Math.max(1, Math.min(100, Math.round(query.limit ?? 20)));
    const scored: Array<{ entry: IndexedTool; score: number; matched: string[] }> = [];

    for (const entry of this.index.values()) {
      const t = entry.tool;
      if (t.hidden && !query.include_hidden) continue;
      if (query.domain && t.domain !== query.domain) continue;
      if (query.category && t.category !== query.category) continue;
      if (query.profile && t.profile !== query.profile) continue;
      if (query.side_effect && t.side_effect !== query.side_effect) continue;

      if (terms.length === 0) {
        scored.push({ entry, score: 1, matched: [] });
        continue;
      }
      // Exact full name always wins.
      if (rawQuery.toLowerCase() === entry.nameLower || rawQuery.toLowerCase() === `vizpex.${entry.nameLower}`) {
        scored.push({ entry, score: 1000, matched: terms });
        continue;
      }
      let score = 0;
      let allMatched = true;
      const matched: string[] = [];
      for (const term of terms) {
        let termScore = 0;
        if (entry.nameTokens.includes(term)) termScore += 10;
        else if (entry.nameTokens.some((token) => token.startsWith(term))) termScore += 6;
        else if (entry.nameTokens.some((token) => token.includes(term))) termScore += 3;
        if (entry.titleTokens.includes(term)) termScore += 5;
        else if (entry.titleTokens.some((token) => token.startsWith(term))) termScore += 2;
        if (entry.tagTokens.includes(term)) termScore += 4;
        else if (entry.tagTokens.some((token) => token.includes(term))) termScore += 1.5;
        if (termScore === 0 && term.length >= 2 && entry.summaryTokens.some((token) => token.includes(term))) termScore += 1;
        if (termScore === 0) {
          allMatched = false;
          break;
        }
        matched.push(term);
        score += termScore;
      }
      if (!allMatched) continue;
      // Prefer shorter, more specific names when scores tie.
      score += Math.max(0, 2 - entry.nameTokens.length * 0.15);
      scored.push({ entry, score, matched });
    }

    scored.sort((a, b) => b.score - a.score || a.entry.tool.name.localeCompare(b.entry.tool.name));
    const slice = scored.slice(0, limit);
    const result: ToolSearchResult = {
      ok: true,
      query: rawQuery,
      total: scored.length,
      returned: slice.length,
      tools: slice.map((item) => summarize(item.entry.tool, query.include_schema === true)),
      domains: this.domains(),
    };
    if (slice.length === 0) {
      result.hint =
        rawQuery === ''
          ? 'No tools matched the filters. Call vizpex.search_tools with no filter to list domains and popular tools.'
          : `No tools matched "${rawQuery}". Try a shorter keyword (for example "scale", "caption", "xfade", "loudness") or browse a domain with {"domain":"clip"}.`;
    } else if (terms.length > 0) {
      const top = slice[0]!.entry.tool.name;
      result.hint = `Invoke a result with vizpex.invoke_tool {"tool":"${top}","arguments":{...}}. Pass expected_revision for project mutations.`;
    }
    return result;
  }

  /** Lightweight domain listing used by the always-on search tool. */
  domainListing(): Array<{ domain: string; count: number; example_tools: string[] }> {
    const byDomain = new Map<string, string[]>();
    for (const item of this.list()) {
      const bucket = byDomain.get(item.domain) ?? [];
      if (bucket.length < 3) bucket.push(item.name);
      byDomain.set(item.domain, bucket);
    }
    const counts = this.counts().by_domain;
    return [...byDomain.entries()]
      .map(([domain, examples]) => ({ domain, count: counts[domain] ?? 0, example_tools: examples }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
  }
}
