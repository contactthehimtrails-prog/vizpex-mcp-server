import type { CapabilityProfile } from '../config.js';
import type { JsonSchema } from './json-schema.js';
import type { ToolDefinition, ToolHandler, ToolSideEffect } from './types.js';

export const TOOL_NAME_PATTERN = /^vizpex\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;

export interface ToolConfig {
  title: string;
  /** One-line summary shown in search results. */
  summary: string;
  /** Longer description; defaults to the summary. */
  description?: string;
  profile?: CapabilityProfile;
  side_effect?: ToolSideEffect;
  category?: string;
  tags?: readonly string[];
  input_schema: JsonSchema;
  handler: ToolHandler;
  estimated_seconds?: number;
  domain?: string;
}

/** Extract the domain segment of a tool name (`vizpex.<domain>.<action>`). */
export function domainOfToolName(name: string): string {
  return name.split('.')[1] ?? 'general';
}

/**
 * Contract: every project-mutating tool requires `expected_revision` for the
 * optimistic revision guard. Hand-written tools that omitted it from their
 * schema get the field injected here so clients always see it as required.
 */
export function ensureExpectedRevisionSchema(schema: JsonSchema): JsonSchema {
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  if (Object.prototype.hasOwnProperty.call(properties, 'expected_revision')) {
    if (required.includes('expected_revision')) return schema;
    return { ...schema, properties, required: [...required, 'expected_revision'] };
  }
  return {
    ...schema,
    properties: {
      ...properties,
      expected_revision: {
        type: 'integer',
        minimum: 1,
        description: 'Project revision this edit is based on (from vizpex.get_state_snapshot or the previous edit result). Rejected with REVISION_CONFLICT if stale.',
      },
    },
    required: [...required, 'expected_revision'],
  };
}

/** Compact tool constructor that validates the naming contract. */
export function tool(name: string, config: ToolConfig): ToolDefinition {
  if (!TOOL_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid tool name "${name}". Expected vizpex.<domain>.<action>[.<subaction>] in lowercase snake_case.`);
  }
  const domain = config.domain ?? domainOfToolName(name);
  const sideEffect = config.side_effect ?? 'none';
  return {
    name,
    domain,
    title: config.title,
    summary: config.summary,
    description: config.description ?? config.summary,
    profile: config.profile ?? 'editor',
    side_effect: sideEffect,
    category: config.category ?? domain,
    tags: [...(config.tags ?? [])],
    input_schema: sideEffect === 'project' ? ensureExpectedRevisionSchema(config.input_schema) : config.input_schema,
    handler: config.handler,
    ...(config.estimated_seconds !== undefined ? { estimated_seconds: config.estimated_seconds } : {}),
  };
}

/** Truncate helper for concise descriptions. */
export function clampText(value: string, max = 240): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
