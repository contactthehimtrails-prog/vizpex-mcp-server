/** Minimal JSON Schema (draft 2020-12 subset) used by the Vizpex tool registry. */

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  title?: string;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  default?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  format?: string;
}

export interface ValidationOutcome {
  valid: boolean;
  errors: string[];
}

export function obj(properties: Record<string, JsonSchema> = {}, required: string[] = [], extra: Partial<JsonSchema> = {}): JsonSchema {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
    ...extra,
  };
}

type NumOpts = { min?: number; max?: number; exclusiveMin?: number; exclusiveMax?: number; default?: number; integer?: boolean; enum?: number[] };
type StrOpts = { enum?: readonly string[]; default?: string; minLength?: number; maxLength?: number; pattern?: string; format?: string };
type ArrOpts = { minItems?: number; maxItems?: number; default?: unknown[] };

export const s = {
  str(description: string, opts: StrOpts = {}): JsonSchema {
    const { enum: enumValues, ...rest } = opts;
    return {
      type: 'string',
      description,
      ...(enumValues ? { enum: [...enumValues] } : {}),
      ...(rest.default !== undefined ? { default: rest.default } : {}),
      ...(rest.minLength !== undefined ? { minLength: rest.minLength } : {}),
      ...(rest.maxLength !== undefined ? { maxLength: rest.maxLength } : {}),
      ...(rest.pattern !== undefined ? { pattern: rest.pattern } : {}),
      ...(rest.format !== undefined ? { format: rest.format } : {}),
    };
  },
  num(description: string, opts: NumOpts = {}): JsonSchema {
    return {
      type: 'number',
      description,
      ...(opts.min !== undefined ? { minimum: opts.min } : {}),
      ...(opts.max !== undefined ? { maximum: opts.max } : {}),
      ...(opts.exclusiveMin !== undefined ? { exclusiveMinimum: opts.exclusiveMin } : {}),
      ...(opts.exclusiveMax !== undefined ? { exclusiveMaximum: opts.exclusiveMax } : {}),
      ...(opts.enum ? { enum: opts.enum } : {}),
      ...(opts.default !== undefined ? { default: opts.default } : {}),
    };
  },
  int(description: string, opts: NumOpts = {}): JsonSchema {
    return { ...s.num(description, opts), type: 'integer' };
  },
  bool(description: string, opts: { default?: boolean } = {}): JsonSchema {
    return { type: 'boolean', description, ...(opts.default !== undefined ? { default: opts.default } : {}) };
  },
  enum(description: string, values: readonly string[], opts: { default?: string } = {}): JsonSchema {
    return { type: 'string', description, enum: [...values], ...(opts.default !== undefined ? { default: opts.default } : {}) };
  },
  arr(description: string, items: JsonSchema, opts: ArrOpts = {}): JsonSchema {
    return {
      type: 'array',
      description,
      items,
      ...(opts.minItems !== undefined ? { minItems: opts.minItems } : {}),
      ...(opts.maxItems !== undefined ? { maxItems: opts.maxItems } : {}),
      ...(opts.default !== undefined ? { default: opts.default } : {}),
    };
  },
  any(description: string, anyOf: JsonSchema[]): JsonSchema {
    return { description, anyOf };
  },
  null(description: string): JsonSchema {
    return { type: 'null', description };
  },
};

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(expected: string, value: unknown): boolean {
  const actual = typeOf(value);
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  if (expected === 'integer') return actual === 'integer';
  return actual === expected;
}

function validateNode(schema: JsonSchema, value: unknown, path: string, errors: string[]): void {
  if (schema.anyOf) {
    const ok = schema.anyOf.some((sub) => validateAgainstSchema(sub, value, path).valid);
    if (!ok) errors.push(`${path} does not match any allowed schema.`);
    return;
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((sub) => validateAgainstSchema(sub, value, path).valid).length;
    if (matches !== 1) errors.push(`${path} must match exactly one allowed schema (matched ${matches}).`);
    return;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(t, value))) {
      const expected = types.join(' | ');
      errors.push(`${path} must be of type ${expected} (received ${typeOf(value)}).`);
      return;
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path} must equal ${JSON.stringify(schema.const)}.`);
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of: ${schema.enum.map((v) => JSON.stringify(v)).join(', ')} (received ${JSON.stringify(value)}).`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(`${path} must be a finite number.`);
      return;
    }
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} must be >= ${schema.minimum} (received ${value}).`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} must be <= ${schema.maximum} (received ${value}).`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(`${path} must be > ${schema.exclusiveMinimum} (received ${value}).`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) errors.push(`${path} must be < ${schema.exclusiveMaximum} (received ${value}).`);
    if (schema.multipleOf !== undefined) {
      const ratio = value / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) errors.push(`${path} must be a multiple of ${schema.multipleOf}.`);
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path} must be at least ${schema.minLength} characters.`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path} must be at most ${schema.maxLength} characters.`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push(`${path} must match pattern ${schema.pattern}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path} must contain at least ${schema.minItems} item(s).`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path} must contain at most ${schema.maxItems} item(s).`);
    if (schema.items) {
      value.forEach((item, index) => validateNode(schema.items as JsonSchema, item, `${path}[${index}]`, errors));
    }
  }
  if (typeOf(value) === 'object') {
    const record = value as Record<string, unknown>;
    if (schema.required) {
      for (const key of schema.required) {
        if (record[key] === undefined) errors.push(`${path}.${key} is required.`);
      }
    }
    const props = schema.properties ?? {};
    for (const [key, propValue] of Object.entries(record)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        validateNode(props[key] as JsonSchema, propValue, `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key} is not a recognized argument.`);
      } else if (typeof schema.additionalProperties === 'object') {
        validateNode(schema.additionalProperties, propValue, `${path}.${key}`, errors);
      }
    }
  }
}

export function validateAgainstSchema(schema: JsonSchema, value: unknown, path = 'arguments'): ValidationOutcome {
  const errors: string[] = [];
  validateNode(schema, value, path, errors);
  return { valid: errors.length === 0, errors };
}

/** Return a copy of `value` with schema defaults filled in for missing object properties. */
export function applySchemaDefaults(schema: JsonSchema, value: unknown): unknown {
  if (value === undefined) return schema.default !== undefined ? structuredClone(schema.default) : undefined;
  if (typeOf(value) === 'object' && schema.properties) {
    const input = { ...(value as Record<string, unknown>) };
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (input[key] === undefined) {
        if (propSchema.default !== undefined) input[key] = structuredClone(propSchema.default);
      } else {
        input[key] = applySchemaDefaults(propSchema, input[key]);
      }
    }
    return input;
  }
  if (Array.isArray(value) && schema.items) {
    return value.map((item) => applySchemaDefaults(schema.items as JsonSchema, item));
  }
  return value;
}

/** Compact, single-line rendering of a JSON schema for tool search results. */
export function describeSchemaArgs(schema: JsonSchema): { required: string[]; optional: string[] } {
  const props = schema.properties ?? {};
  const required = schema.required ?? [];
  return {
    required: [...required],
    optional: Object.keys(props).filter((key) => !required.includes(key)),
  };
}
