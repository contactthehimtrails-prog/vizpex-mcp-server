import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import { InvalidGrantError, InvalidTokenError, InvalidRequestError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { writeJsonAtomic } from '../util/fs.js';

export const OAUTH_SCOPES = ['vizpex'] as const;
export const OAUTH_CALLBACK_PATH = '/oauth/callback';

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const CONSENT_TTL_MS = 10 * 60 * 1000;

interface TokenRecord {
  token_hash: string;
  client_id: string;
  client_name: string | null;
  scopes: string[];
  created_at: number;
  expires_at: number;
  resource: string | null;
  revoked_at: number | null;
}

interface AuthCodeRecord {
  code_hash: string;
  client_id: string;
  client_name: string | null;
  code_challenge: string;
  redirect_uri: string;
  scopes: string[];
  resource: string | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

interface PendingConsent {
  id: string;
  client_id: string;
  client_name: string | null;
  redirect_uri: string;
  state: string | null;
  scopes: string[];
  code_challenge: string;
  resource: string | null;
  created_at: number;
  expires_at: number;
}

interface OAuthStoreFile {
  schema_version: '1.0';
  clients: OAuthClientInformationFull[];
  access_tokens: TokenRecord[];
  refresh_tokens: TokenRecord[];
  auth_codes: AuthCodeRecord[];
}

export interface ConsentView {
  id: string;
  client_name: string;
  client_id: string;
  scopes: string[];
  redirect_host: string;
  redirect_uri: string;
  created_at: string;
  expires_at: string;
  requires_password: boolean;
}

export type ConsentDecision =
  | { ok: true; decision: 'approved' | 'denied'; redirect_url: string }
  | { ok: false; status: number; error: string };

export interface VizpexOAuthOptions {
  /** Directory where oauth.json is stored. Omit for a purely in-memory provider (tests). */
  stateDir?: string;
  password?: string;
  /** Local-development convenience: skip the consent screen (only honoured when explicitly set). */
  autoApprove?: boolean;
  accessTokenTtlSec?: number;
  refreshTokenTtlSec?: number;
  now?: () => number;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(sha256(a), 'hex');
  const right = Buffer.from(sha256(b), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Persistent OAuth 2.1 authorization-server provider for the Streamable HTTP
 * transport. Only SHA-256 hashes of authorization codes, access tokens and
 * refresh tokens are written to disk. PKCE S256 validation is performed by the
 * MCP SDK token handler using `challengeForAuthorizationCode`.
 */
export class VizpexOAuthProvider implements OAuthServerProvider {
  readonly skipLocalPkceValidation = false;
  private readonly storePath: string | null;
  private readonly password: string | undefined;
  private readonly autoApprove: boolean;
  private readonly accessTtlMs: number;
  private readonly refreshTtlMs: number;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingConsent>();
  private store: OAuthStoreFile;
  private writeTail: Promise<void> = Promise.resolve();
  private readonly clients: Map<string, OAuthClientInformationFull>;
  readonly clientsStore: OAuthRegisteredClientsStore;
  /** Optional redirect target appended to the consent page ("back to client" hint only). */
  callbackPath = OAUTH_CALLBACK_PATH;

  constructor(options: VizpexOAuthOptions = {}) {
    this.storePath = options.stateDir ? join(options.stateDir, 'oauth.json') : null;
    this.password = options.password && options.password !== '' ? options.password : undefined;
    this.autoApprove = options.autoApprove === true;
    this.accessTtlMs = Math.max(60, options.accessTokenTtlSec ?? 3600) * 1000;
    this.refreshTtlMs = Math.max(300, options.refreshTokenTtlSec ?? 2_592_000) * 1000;
    this.now = options.now ?? (() => Date.now());
    this.store = this.load();
    this.clients = new Map(this.store.clients.map((client) => [client.client_id, client]));
    this.clientsStore = {
      getClient: (clientId: string) => {
        const client = this.clients.get(clientId);
        return client ? clone(client) : undefined;
      },
      registerClient: (metadata) => {
        const issuedAt = Math.floor(this.now() / 1000);
        const client = {
          ...metadata,
          client_id: randomUUID(),
          client_id_issued_at: issuedAt,
        } as OAuthClientInformationFull;
        this.clients.set(client.client_id, client);
        this.store.clients.push(clone(client));
        this.prune();
        this.schedulePersist();
        return clone(client);
      },
    };
  }

  private load(): OAuthStoreFile {
    const empty: OAuthStoreFile = { schema_version: '1.0', clients: [], access_tokens: [], refresh_tokens: [], auth_codes: [] };
    if (!this.storePath) return empty;
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8')) as Partial<OAuthStoreFile>;
      if (parsed && parsed.schema_version === '1.0' && Array.isArray(parsed.clients) && Array.isArray(parsed.access_tokens) && Array.isArray(parsed.refresh_tokens) && Array.isArray(parsed.auth_codes)) {
        return {
          schema_version: '1.0',
          clients: parsed.clients,
          access_tokens: parsed.access_tokens,
          refresh_tokens: parsed.refresh_tokens,
          auth_codes: parsed.auth_codes,
        };
      }
    } catch {
      // Missing or unreadable store: start fresh.
    }
    return empty;
  }

  private schedulePersist(): void {
    if (!this.storePath) return;
    const snapshot = clone(this.store);
    this.writeTail = this.writeTail
      .then(() => writeJsonAtomic(this.storePath as string, snapshot))
      .catch(() => {
        // Persistence failures must not break an in-flight OAuth exchange; the next write retries.
      });
  }

  /** Wait for pending persistence writes (used by tests and graceful shutdown). */
  async flush(): Promise<void> {
    await this.writeTail;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, request] of this.pending) {
      if (request.expires_at <= now) this.pending.delete(id);
    }
    this.store.auth_codes = this.store.auth_codes.filter((record) => record.expires_at + 10 * 60_000 > now);
    this.store.access_tokens = this.store.access_tokens.filter((record) => record.expires_at + 24 * 3600_000 > now);
    this.store.refresh_tokens = this.store.refresh_tokens.filter((record) => record.expires_at + 24 * 3600_000 > now);
  }

  private buildRedirect(redirectUri: string, params: Record<string, string | null | undefined>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
    }
    return url.href;
  }

  private issueCode(request: Pick<PendingConsent, 'client_id' | 'client_name' | 'code_challenge' | 'redirect_uri' | 'scopes' | 'resource'>): string {
    const now = this.now();
    const code = `vzp_code_${randomBytes(32).toString('base64url')}`;
    this.store.auth_codes.push({
      code_hash: sha256(code),
      client_id: request.client_id,
      client_name: request.client_name,
      code_challenge: request.code_challenge,
      redirect_uri: request.redirect_uri,
      scopes: [...request.scopes],
      resource: request.resource,
      created_at: now,
      expires_at: now + AUTH_CODE_TTL_MS,
      used_at: null,
    });
    this.prune();
    this.schedulePersist();
    return code;
  }

  private issueTokens(clientId: string, clientName: string | null, scopes: string[], resource: string | null): OAuthTokens {
    const now = this.now();
    const accessToken = `vzp_at_${randomBytes(32).toString('base64url')}`;
    const refreshToken = `vzp_rt_${randomBytes(32).toString('base64url')}`;
    const normalizedScopes = scopes.length > 0 ? scopes : [...OAUTH_SCOPES];
    this.store.access_tokens.push({
      token_hash: sha256(accessToken),
      client_id: clientId,
      client_name: clientName,
      scopes: normalizedScopes,
      created_at: now,
      expires_at: now + this.accessTtlMs,
      resource,
      revoked_at: null,
    });
    this.store.refresh_tokens.push({
      token_hash: sha256(refreshToken),
      client_id: clientId,
      client_name: clientName,
      scopes: normalizedScopes,
      created_at: now,
      expires_at: now + this.refreshTtlMs,
      resource,
      revoked_at: null,
    });
    this.prune();
    this.schedulePersist();
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(this.accessTtlMs / 1000),
      refresh_token: refreshToken,
      scope: normalizedScopes.join(' '),
    };
  }

  // ---------------------------------------------------------------------------
  // OAuthServerProvider implementation
  // ---------------------------------------------------------------------------

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.prune();
    const now = this.now();
    const request: PendingConsent = {
      id: `cs_${randomBytes(16).toString('base64url')}`,
      client_id: client.client_id,
      client_name: client.client_name ?? null,
      redirect_uri: params.redirectUri,
      state: params.state ?? null,
      scopes: params.scopes && params.scopes.length > 0 ? params.scopes : [...OAUTH_SCOPES],
      code_challenge: params.codeChallenge,
      resource: params.resource?.href ?? null,
      created_at: now,
      expires_at: now + CONSENT_TTL_MS,
    };
    if (this.autoApprove) {
      const code = this.issueCode(request);
      res.redirect(302, this.buildRedirect(request.redirect_uri, { code, state: request.state }));
      return;
    }
    this.pending.set(request.id, request);
    res.redirect(302, `/consent?id=${encodeURIComponent(request.id)}`);
  }

  /** Return the safe, displayable consent request for the local approval page. */
  getConsent(id: string): ConsentView | null {
    this.prune();
    const request = this.pending.get(id);
    if (!request) return null;
    let redirectHost = request.redirect_uri;
    try {
      const url = new URL(request.redirect_uri);
      redirectHost = url.host;
    } catch {
      redirectHost = request.redirect_uri;
    }
    return {
      id: request.id,
      client_name: request.client_name ?? 'Unnamed MCP client',
      client_id: request.client_id,
      scopes: request.scopes,
      redirect_host: redirectHost,
      redirect_uri: request.redirect_uri,
      created_at: new Date(request.created_at).toISOString(),
      expires_at: new Date(request.expires_at).toISOString(),
      requires_password: this.password !== undefined,
    };
  }

  /** Approve or deny a pending consent request from the local consent page. */
  decideConsent(id: string, decision: 'approve' | 'deny', password?: string): ConsentDecision {
    this.prune();
    const request = this.pending.get(id);
    if (!request) {
      return { ok: false, status: 404, error: 'This authorization request was not found or has expired. Return to your MCP client and start the connection again.' };
    }
    if (decision !== 'approve' && decision !== 'deny') {
      return { ok: false, status: 400, error: 'Invalid decision.' };
    }
    if (decision === 'deny') {
      this.pending.delete(id);
      return {
        ok: true,
        decision: 'denied',
        redirect_url: this.buildRedirect(request.redirect_uri, { error: 'access_denied', error_description: 'The user denied the authorization request.', state: request.state }),
      };
    }
    if (this.password !== undefined) {
      if (typeof password !== 'string' || !safeEqual(password, this.password)) {
        return { ok: false, status: 403, error: 'Incorrect approval password.' };
      }
    }
    this.pending.delete(id);
    const code = this.issueCode(request);
    return {
      ok: true,
      decision: 'approved',
      redirect_url: this.buildRedirect(request.redirect_uri, { code, state: request.state }),
    };
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    this.prune();
    const hash = sha256(authorizationCode);
    const record = this.store.auth_codes.find((item) => item.code_hash === hash);
    if (!record) throw new InvalidGrantError('Invalid authorization code.');
    if (record.client_id !== client.client_id) throw new InvalidGrantError('Authorization code was not issued to this client.');
    if (record.used_at !== null) throw new InvalidGrantError('Authorization code has already been used.');
    if (record.expires_at <= this.now()) throw new InvalidGrantError('Authorization code has expired.');
    return record.code_challenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string, _codeVerifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    this.prune();
    const hash = sha256(authorizationCode);
    const record = this.store.auth_codes.find((item) => item.code_hash === hash);
    if (!record) throw new InvalidGrantError('Invalid authorization code.');
    if (record.client_id !== client.client_id) throw new InvalidGrantError('Authorization code was not issued to this client.');
    if (record.used_at !== null) throw new InvalidGrantError('Authorization code has already been used.');
    if (record.expires_at <= this.now()) throw new InvalidGrantError('Authorization code has expired.');
    if (redirectUri !== undefined && redirectUri !== record.redirect_uri) throw new InvalidGrantError('redirect_uri does not match the authorization request.');
    record.used_at = this.now();
    this.schedulePersist();
    return this.issueTokens(client.client_id, record.client_name, record.scopes, resource?.href ?? record.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    this.prune();
    const hash = sha256(refreshToken);
    const record = this.store.refresh_tokens.find((item) => item.token_hash === hash);
    if (!record) throw new InvalidGrantError('Invalid refresh token.');
    if (record.client_id !== client.client_id) throw new InvalidGrantError('Refresh token was not issued to this client.');
    if (record.revoked_at !== null) throw new InvalidGrantError('Refresh token has been revoked.');
    if (record.expires_at <= this.now()) throw new InvalidGrantError('Refresh token has expired.');
    // Rotate the refresh token on every use.
    record.revoked_at = this.now();
    this.schedulePersist();
    const granted = scopes && scopes.length > 0 ? scopes.filter((scope) => record.scopes.includes(scope)) : record.scopes;
    return this.issueTokens(client.client_id, record.client_name, granted.length > 0 ? granted : record.scopes, resource?.href ?? record.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const hash = sha256(token);
    const record = this.store.access_tokens.find((item) => item.token_hash === hash);
    if (!record) throw new InvalidTokenError('Invalid access token.');
    if (record.revoked_at !== null) throw new InvalidTokenError('Access token has been revoked.');
    if (record.expires_at <= this.now()) throw new InvalidTokenError('Access token has expired.');
    let parsedResource: URL | undefined;
    if (record.resource) {
      try {
        parsedResource = new URL(record.resource);
      } catch {
        parsedResource = undefined;
      }
    }
    return {
      token,
      clientId: record.client_id,
      scopes: [...record.scopes],
      expiresAt: Math.floor(record.expires_at / 1000),
      ...(parsedResource ? { resource: parsedResource } : {}),
      extra: { client_name: record.client_name },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const hash = sha256(request.token);
    const now = this.now();
    let changed = false;
    for (const record of [...this.store.access_tokens, ...this.store.refresh_tokens]) {
      if (record.token_hash === hash && record.client_id === client.client_id && record.revoked_at === null) {
        record.revoked_at = now;
        changed = true;
      }
    }
    if (changed) this.schedulePersist();
  }

  /** Diagnostics used by tests and the doctor command (never exposes secrets). */
  stats(): { clients: number; access_tokens: number; refresh_tokens: number; auth_codes: number; pending_consents: number; password_required: boolean; auto_approve: boolean; persistent: boolean } {
    this.prune();
    return {
      clients: this.clients.size,
      access_tokens: this.store.access_tokens.length,
      refresh_tokens: this.store.refresh_tokens.length,
      auth_codes: this.store.auth_codes.length,
      pending_consents: this.pending.size,
      password_required: this.password !== undefined,
      auto_approve: this.autoApprove,
      persistent: this.storePath !== null,
    };
  }
}

/** Escape untrusted text before inserting it into the consent HTML page. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render the local consent approval page (self-contained HTML, no external assets). */
export function renderConsentPage(consent: ConsentView, errorMessage?: string): string {
  const scopeList = consent.scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join('');
  const passwordField = consent.requires_password
    ? `<label class="field" for="password">Approval password (VIZPEX_OAUTH_PASSWORD)
         <input id="password" name="password" type="password" autocomplete="current-password" required />
       </label>`
    : '';
  const error = errorMessage ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Authorize ${escapeHtml(consent.client_name)} · Vizpex MCP</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0d12; color: #f4f6fb; font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { width: min(560px, calc(100vw - 32px)); background: #141822; border: 1px solid #283042; border-radius: 16px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,.45); }
  h1 { font-size: 21px; margin: 0 0 6px; }
  p { margin: 8px 0; color: #c3cadb; }
  code { background: #0b0d12; border: 1px solid #2a3245; padding: 2px 6px; border-radius: 6px; color: #8fe3ff; }
  ul { margin: 8px 0 16px; padding-left: 20px; }
  .meta { font-size: 13px; color: #8d98b3; }
  .error { background: #3a1620; border: 1px solid #7a2b3d; color: #ffd7df; padding: 10px 12px; border-radius: 10px; margin-bottom: 14px; }
  .field { display: grid; gap: 6px; font-size: 13px; color: #9aa6c2; margin: 14px 0; }
  input[type=password] { background: #0b0d12; border: 1px solid #2d3650; border-radius: 10px; color: #f4f6fb; padding: 10px 12px; font-size: 15px; }
  .actions { display: flex; gap: 12px; margin-top: 18px; flex-wrap: wrap; }
  button { border-radius: 10px; padding: 11px 18px; font-size: 15px; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
  .approve { background: #2ed3b7; color: #04221d; flex: 1; }
  .deny { background: transparent; border-color: #38425c; color: #c3cadb; }
</style>
</head>
<body>
<main>
  <h1>Authorize ${escapeHtml(consent.client_name)}</h1>
  <p class="meta">Client ID: <code>${escapeHtml(consent.client_id)}</code></p>
  ${error}
  <p><strong>${escapeHtml(consent.client_name)}</strong> is requesting access to your local Vizpex MCP server and will be able to edit the current project within the server's capability profile.</p>
  <p>After approval you will be redirected to <code>${escapeHtml(consent.redirect_host)}</code>.</p>
  <p>Requested scopes:</p>
  <ul>${scopeList}</ul>
  <p class="meta">This request expires at ${escapeHtml(consent.expires_at)}. Only approve if you started this connection from your MCP client.</p>
  <form method="post" action="/consent/decision">
    <input type="hidden" name="id" value="${escapeHtml(consent.id)}" />
    ${passwordField}
    <div class="actions">
      <button class="approve" type="submit" name="decision" value="approve">Approve access</button>
      <button class="deny" type="submit" name="decision" value="deny">Deny</button>
    </div>
  </form>
</main>
</body>
</html>`;
}

/** Small self-contained HTML page shown when a consent request is invalid or expired. */
export function renderMessagePage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(title)} · Vizpex MCP</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#f4f6fb;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}main{width:min(520px,calc(100vw - 32px));background:#141822;border:1px solid #283042;border-radius:16px;padding:28px}h1{font-size:20px;margin:0 0 8px}p{color:#c3cadb}</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

export function newOAuthState(): string {
  return randomBytes(24).toString('base64url');
}

void InvalidRequestError;
