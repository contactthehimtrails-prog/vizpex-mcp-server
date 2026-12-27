import { VizpexError } from '../util/result.js';

export class RevisionConflictError extends VizpexError {
  constructor(expected: number, actual: number) {
    super('REVISION_CONFLICT', `Revision conflict: expected ${expected}, editor is at ${actual}. Refresh state before editing.`, {
      details: { expected_revision: expected, actual_revision: actual },
    });
    this.name = 'RevisionConflictError';
  }
}

export class PatchInvalidError extends VizpexError {
  constructor(message: string, op?: string, details?: Record<string, unknown>) {
    super('PATCH_INVALID', message, { details: { ...details, ...(op ? { op } : {}) } });
    this.name = 'PatchInvalidError';
  }
}

export class NotFoundError extends VizpexError {
  constructor(entity: string, id: string) {
    super('NOT_FOUND', `${entity} "${id}" was not found in the active project.`, { details: { entity, id } });
    this.name = 'NotFoundError';
  }
}

export class BridgeUnavailableError extends VizpexError {
  constructor(url: string, cause?: unknown) {
    super('BRIDGE_UNAVAILABLE', `Editor bridge is not reachable at ${url}. Check the bridge URL and that the editor is running.`, {
      cause,
      details: { url },
    });
    this.name = 'BridgeUnavailableError';
  }
}
