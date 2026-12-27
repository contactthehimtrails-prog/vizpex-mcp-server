export interface ToolResult {
  ok: boolean;
  code?: string;
  message?: string;
  [key: string]: unknown;
}

export class VizpexError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly uncertain: boolean;

  constructor(code: string, message: string, options: { details?: Record<string, unknown>; uncertain?: boolean; cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'VizpexError';
    this.code = code;
    this.details = options.details;
    this.uncertain = options.uncertain ?? false;
  }
}

/** An adapter call may have reached the editor but no trustworthy outcome was observed. */
export class UncertainOutcomeError extends VizpexError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('HOST_RECOVERY_REQUIRED', message, { details, uncertain: true });
    this.name = 'UncertainOutcomeError';
  }
}

export function errorResult(error: unknown, extra: Record<string, unknown> = {}): ToolResult {
  if (error instanceof VizpexError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
      ...extra,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, code: 'INTERNAL_ERROR', message, ...extra };
}

export function okResult(data: Record<string, unknown> = {}): ToolResult {
  return { ok: true, ...data };
}
