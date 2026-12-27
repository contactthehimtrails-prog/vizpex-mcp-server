import { randomBytes } from 'node:crypto';
import { readJsonFile, writeJsonAtomic } from '../util/fs.js';
import { VizpexError } from '../util/result.js';

export interface RecoveryRecord {
  /** Single-use acknowledgement token (rcv_...). */
  token: string;
  operation_id: string;
  tool: string | null;
  phase: 'awaiting_ack' | 'acknowledged' | 'expired';
  created_at: string;
  reason: string;
  message: string;
  /** SHA-256 of the invoked arguments, when the record comes from the gateway. */
  arguments_hash?: string | null;
  expected_revision?: number | null;
  last_known_revision?: number | null;
  acknowledged_at?: string;
  acknowledgement_note?: string;
  acknowledged_after_revision?: number | null;
}

interface RecoveryStoreFile {
  schema_version: '1.0';
  pending: RecoveryRecord[];
  log: RecoveryRecord[];
}

export interface RecoveryStatus {
  /** True when at least one recovery record awaits acknowledgement. Mutations are blocked while true. */
  blocked: boolean;
  pending_count: number;
  pending: Array<Omit<RecoveryRecord, 'token'> & { token_hint: string }>;
  recent: RecoveryRecord[];
}

export interface RecoveryManagerOptions {
  /** JSON persistence path. Omit (or pass null) for an in-memory manager. */
  filePath?: string | null;
  maxLogEntries?: number;
}

export class RecoveryTokenError extends VizpexError {
  constructor(message: string) {
    super('RECOVERY_TOKEN_INVALID', message);
    this.name = 'RecoveryTokenError';
  }
}

export class HostRecoveryRequiredError extends VizpexError {
  readonly recovery: RecoveryRecord;
  constructor(recovery: RecoveryRecord) {
    super('HOST_RECOVERY_REQUIRED', recovery.message, {
      details: recoveryView(recovery),
    });
    this.name = 'HostRecoveryRequiredError';
    this.recovery = recovery;
  }
}

function recoveryView(record: RecoveryRecord): Record<string, unknown> {
  return {
    token: record.token,
    operation_id: record.operation_id,
    phase: record.phase,
    created_at: record.created_at,
    reason: record.reason,
    tool: record.tool,
    expected_revision: record.expected_revision ?? null,
    last_known_revision: record.last_known_revision ?? null,
  };
}

function emptyStore(): RecoveryStoreFile {
  return { schema_version: '1.0', pending: [], log: [] };
}

function tokenHint(token: string): string {
  return token.length <= 10 ? 'rcv_…' : `${token.slice(0, 8)}…${token.slice(-4)}`;
}

/**
 * Durable recovery ledger for uncertain editor outcomes.
 *
 * When an adapter call may have reached the editor but no trustworthy result
 * came back, the gateway records a recovery entry and blocks every project
 * mutation until a caller explicitly acknowledges that the host state has been
 * inspected. Acknowledgements are single-use and persisted together with the
 * recovery history.
 */
export class RecoveryManager {
  private readonly filePath: string | null;
  private readonly maxLogEntries: number;
  private store: RecoveryStoreFile | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: RecoveryManagerOptions = {}) {
    this.filePath = options.filePath ?? null;
    this.maxLogEntries = options.maxLogEntries ?? 100;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureLoaded(): Promise<RecoveryStoreFile> {
    if (this.store) return this.store;
    if (this.filePath) {
      const existing = await readJsonFile<RecoveryStoreFile | null>(this.filePath, null);
      if (existing && existing.schema_version === '1.0' && Array.isArray(existing.pending) && Array.isArray(existing.log)) {
        this.store = existing;
        return existing;
      }
    }
    this.store = emptyStore();
    return this.store;
  }

  private async persist(): Promise<void> {
    if (this.filePath && this.store) await writeJsonAtomic(this.filePath, this.store);
  }

  async record(input: {
    operation_id?: string;
    tool?: string | null;
    reason: string;
    message: string;
    arguments_hash?: string | null;
    expected_revision?: number | null;
    last_known_revision?: number | null;
  }): Promise<RecoveryRecord> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      const record: RecoveryRecord = {
        token: `rcv_${randomBytes(18).toString('hex')}`,
        operation_id: input.operation_id ?? `op_${randomBytes(8).toString('hex')}`,
        tool: input.tool ?? null,
        phase: 'awaiting_ack',
        created_at: new Date().toISOString(),
        reason: input.reason,
        message: input.message,
        arguments_hash: input.arguments_hash ?? null,
        expected_revision: input.expected_revision ?? null,
        last_known_revision: input.last_known_revision ?? null,
      };
      store.pending.push(record);
      await this.persist();
      return record;
    });
  }

  async status(): Promise<RecoveryStatus> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return {
        blocked: store.pending.length > 0,
        pending_count: store.pending.length,
        pending: store.pending.map((record) => {
          const { token, ...rest } = record;
          return { ...rest, token_hint: tokenHint(token) };
        }),
        recent: store.log.slice(-10).reverse(),
      };
    });
  }

  async getPending(): Promise<RecoveryRecord[]> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return store.pending.map((record) => ({ ...record }));
    });
  }

  async getByToken(token: string): Promise<RecoveryRecord | null> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      return store.pending.find((record) => record.token === token) ?? null;
    });
  }

  /**
   * Acknowledge a pending recovery. The token must match an awaiting record and
   * is consumed immediately. `note` is stored for the audit trail.
   */
  async acknowledge(token: string, note?: string, options: { current_revision?: number | null } = {}): Promise<{ record: RecoveryRecord; remaining_pending: number }> {
    return this.enqueue(async () => {
      const store = await this.ensureLoaded();
      const index = store.pending.findIndex((record) => record.token === token);
      if (index < 0) {
        const known = store.log.some((record) => record.token === token);
        throw new RecoveryTokenError(
          known
            ? 'This recovery token was already consumed. Read vizpex://project/state for pending recovery records.'
            : 'Unknown recovery token. Read vizpex://project/state or call vizpex.recovery.status to get the current token.',
        );
      }
      const [record] = store.pending.splice(index, 1);
      if (!record) throw new RecoveryTokenError('Recovery record disappeared while acknowledging.');
      const resolved: RecoveryRecord = {
        ...record,
        phase: 'acknowledged',
        acknowledged_at: new Date().toISOString(),
        acknowledgement_note: note?.trim() || 'Host state inspected by operator.',
        acknowledged_after_revision: options.current_revision ?? null,
      };
      store.log.push(resolved);
      if (store.log.length > this.maxLogEntries) store.log.splice(0, store.log.length - this.maxLogEntries);
      await this.persist();
      return { record: resolved, remaining_pending: store.pending.length };
    });
  }
}

/** Build the recovery-required error payload returned by the gateway. */
export function buildRecoveryError(record: RecoveryRecord): VizpexError {
  return new HostRecoveryRequiredError(record);
}
