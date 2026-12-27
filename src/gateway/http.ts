import { randomUUID } from 'node:crypto';
import { createServer as createNodeServer, type Server as NodeHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { VizpexConfig } from '../config.js';
import { paths } from '../paths.js';
import { createVizpexServer } from '../server.js';
import type { VizpexGateway } from './gateway.js';
import {
  OAUTH_SCOPES,
  VizpexOAuthProvider,
  renderConsentPage,
  renderMessagePage,
  type VizpexOAuthOptions,
} from './oauth.js';

export interface HttpAppOptions {
  /** Bind host used to build the public origin when no public URL is configured. */
  host?: string;
  /** Port used to build the public origin. */
  port?: number;
  /** Public origin (e.g. https://vizpex.example.com or a tunnel URL). */
  publicUrl?: string;
  /** Enable OAuth 2.1 + PKCE bearer auth. Defaults to true. */
  auth?: boolean;
  /** Allow binding a non-loopback host without auth. Never enable on untrusted networks. */
  allowInsecureNoAuth?: boolean;
  /** Override OAuth provider options (tests). */
  oauthOptions?: VizpexOAuthOptions;
  /** Optional logger for server-side diagnostics (never receives tokens). */
  log?: (message: string) => void;
}

export interface VizpexHttpApp {
  app: Express;
  oauth: VizpexOAuthProvider | null;
  authEnabled: boolean;
  /** Public origin (no trailing slash) used for OAuth metadata and resource URLs. */
  publicUrl: string;
  /** MCP endpoint URL. */
  mcpUrl: string;
  /** OAuth protected-resource metadata URL advertised in WWW-Authenticate. */
  resourceMetadataUrl: string;
  /** Close every active MCP session and flush the OAuth store. */
  close(): Promise<void>;
  /** Number of live MCP sessions (diagnostics / tests). */
  sessionCount(): number;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK_HOSTS.has(normalized) || normalized === '::1';
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function jsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({
    jsonrpc: '2.0',
    error: { code, message },
    id: null,
  });
}

function buildAllowedHosts(publicUrl: string, port: number | undefined): string[] {
  const hosts = new Set<string>();
  try {
    const url = new URL(publicUrl);
    hosts.add(url.host);
    if (url.port === '' || url.port === (url.protocol === 'https:' ? '443' : '80')) {
      hosts.add(url.hostname);
    }
  } catch {
    // Should not happen: publicUrl is validated before this call.
  }
  if (port !== undefined) {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) hosts.add(`${host}:${port}`);
  }
  return [...hosts];
}

/**
 * Build the Express application that exposes the MCP Streamable HTTP endpoint,
 * the OAuth 2.1 + PKCE authorization server endpoints and the local consent page.
 */
export function createHttpApp(gateway: VizpexGateway, config: VizpexConfig, options: HttpAppOptions = {}): VizpexHttpApp {
  const log = options.log ?? (() => undefined);
  const host = options.host ?? config.httpHost;
  const port = options.port ?? config.httpPort;
  const authEnabled = options.auth !== false;
  const loopback = isLoopbackHost(host);
  const explicitPublicUrl = options.publicUrl ?? config.publicUrl;

  if (!authEnabled && !loopback && options.allowInsecureNoAuth !== true) {
    throw new Error(
      `Refusing to start HTTP without authentication on non-loopback host "${host}". Enable OAuth (default) or set VIZPEX_ALLOW_INSECURE_HTTP=1 only on a trusted private network.`,
    );
  }

  let publicUrl: string;
  if (explicitPublicUrl) {
    publicUrl = stripTrailingSlash(explicitPublicUrl);
    let parsed: URL;
    try {
      parsed = new URL(publicUrl);
    } catch {
      throw new Error(`Invalid public URL "${explicitPublicUrl}". Expected an absolute http(s) URL.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Invalid public URL protocol "${parsed.protocol}". Use http or https.`);
    }
  } else if (loopback) {
    publicUrl = `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
  } else if (authEnabled) {
    throw new Error(
      `OAuth on non-loopback host "${host}" requires a public https origin. Set VIZPEX_PUBLIC_URL (for example an https tunnel URL) or bind 127.0.0.1.`,
    );
  } else {
    publicUrl = `http://${host}:${port}`;
  }

  const origin = new URL(publicUrl).origin;
  if (new URL(publicUrl).pathname !== '/' && new URL(publicUrl).pathname !== '') {
    // OAuth discovery endpoints live at the origin root, so a path prefix is not supported.
    publicUrl = origin;
  }
  const issuerUrl = new URL(publicUrl);
  const mcpUrl = `${publicUrl}/mcp`;
  const resourceServerUrl = new URL(mcpUrl);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceServerUrl);
  const allowedHosts = buildAllowedHosts(publicUrl, port > 0 ? port : undefined);

  const app = express();
  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  interface SessionEntry {
    transport: StreamableHTTPServerTransport;
    server: McpServer;
    created_at: number;
  }
  const sessions = new Map<string, SessionEntry>();

  const closeSession = async (sessionId: string): Promise<void> => {
    const entry = sessions.get(sessionId);
    if (!entry) return;
    sessions.delete(sessionId);
    try {
      await entry.transport.close();
    } catch {
      // Already closed.
    }
    try {
      await entry.server.close();
    } catch {
      // Already closed.
    }
  };

  // -------------------------------------------------------------------------
  // Public health + human-readable landing page
  // -------------------------------------------------------------------------
  app.get('/health', (_req: Request, res: Response) => {
    const counts = gateway.registry.counts();
    res.json({
      ok: true,
      name: '@vizpex/mcp-server',
      version: config.version,
      transport: 'streamable-http',
      mcp_url: mcpUrl,
      auth: {
        enabled: authEnabled,
        type: authEnabled ? 'oauth2.1+pkce' : 'none',
        authorization_server: authEnabled ? publicUrl : null,
        resource_metadata: authEnabled ? resourceMetadataUrl : null,
      },
      profile: config.profile,
      registry: { total_tools: counts.total, searchable: counts.searchable, domains: gateway.registry.domains().length },
      sessions: sessions.size,
    });
  });

  app.get('/', (_req: Request, res: Response) => {
    res.type('html').send(
      renderMessagePage(
        'Vizpex MCP Server',
        `Streamable HTTP endpoint: ${mcpUrl}. ${authEnabled ? 'OAuth 2.1 + PKCE is required; configure your MCP client with this URL.' : 'Authentication is disabled for this local session.'} Health: /health`,
      ),
    );
  });

  // -------------------------------------------------------------------------
  // OAuth 2.1 + PKCE (authorization server embedded in the MCP server)
  // -------------------------------------------------------------------------
  let oauth: VizpexOAuthProvider | null = null;
  if (authEnabled) {
    oauth = new VizpexOAuthProvider({
      stateDir: config.stateDir,
      password: config.oauthPassword,
      autoApprove: config.oauthAutoApprove,
      accessTokenTtlSec: config.oauthAccessTokenTtlSec,
      refreshTokenTtlSec: config.oauthRefreshTokenTtlSec,
      ...options.oauthOptions,
    });

    app.use(
      mcpAuthRouter({
        provider: oauth,
        issuerUrl,
        baseUrl: issuerUrl,
        resourceServerUrl,
        scopesSupported: [...OAUTH_SCOPES],
        resourceName: 'Vizpex MCP Server',
        serviceDocumentationUrl: new URL('https://www.npmjs.com/package/@vizpex/mcp-server'),
      }),
    );

    // Local consent page: the authorize handler redirects here after validating the client + PKCE challenge.
    app.get('/consent', (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
      const id = typeof req.query.id === 'string' ? req.query.id : '';
      const consent = oauth?.getConsent(id) ?? null;
      if (!consent) {
        res
          .status(404)
          .type('html')
          .send(renderMessagePage('Authorization request expired', 'This authorization request was not found or has expired. Return to your MCP client and start the connection again.'));
        return;
      }
      res.status(200).type('html').send(renderConsentPage(consent));
    });

    app.post('/consent/decision', (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const id = typeof body.id === 'string' ? body.id : '';
      const decision = body.decision === 'approve' ? 'approve' : body.decision === 'deny' ? 'deny' : '';
      const password = typeof body.password === 'string' ? body.password : undefined;
      if (decision === '' || id === '') {
        res.status(400).type('html').send(renderMessagePage('Invalid request', 'The consent decision was malformed. Return to your MCP client and start again.'));
        return;
      }
      const outcome = oauth?.decideConsent(id, decision, password);
      if (!outcome) {
        res.status(500).type('html').send(renderMessagePage('Authorization unavailable', 'OAuth is not enabled on this server.'));
        return;
      }
      if (!outcome.ok) {
        const stillPending = oauth?.getConsent(id) ?? null;
        if (stillPending) {
          // Typically a wrong approval password: keep the request pending and re-render the form.
          res.status(outcome.status).type('html').send(renderConsentPage(stillPending, outcome.error));
          return;
        }
        res.status(outcome.status).type('html').send(renderMessagePage('Authorization request expired', outcome.error));
        return;
      }
      res.redirect(302, outcome.redirect_url);
    });
  }

  // -------------------------------------------------------------------------
  // MCP Streamable HTTP endpoint (stateful sessions)
  // -------------------------------------------------------------------------
  const mcpMiddleware: express.RequestHandler[] = [];
  if (authEnabled && oauth) {
    mcpMiddleware.push(
      requireBearerAuth({
        verifier: oauth,
        resourceMetadataUrl,
      }),
    );
  }

  const handleMcpPost = async (req: Request, res: Response): Promise<void> => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    try {
      if (sessionId) {
        const entry = sessions.get(sessionId);
        if (!entry) {
          jsonRpcError(res, 404, -32000, 'Bad Request: No valid session ID provided. Initialize a new session.');
          return;
        }
        await entry.transport.handleRequest(req, res, req.body);
        return;
      }
      if (!isInitializeRequest(req.body)) {
        jsonRpcError(res, 400, -32000, 'Bad Request: No valid session ID provided. Send an initialize request first.');
        return;
      }
      const server = createVizpexServer(gateway);
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        allowedHosts,
        onsessioninitialized: (newSessionId: string) => {
          sessions.set(newSessionId, { transport, server, created_at: Date.now() });
        },
      });
      transport.onclose = () => {
        const closedId = transport.sessionId;
        if (closedId) sessions.delete(closedId);
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log(`[vizpex-http] /mcp POST error: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        jsonRpcError(res, 500, -32603, 'Internal server error while handling the MCP request.');
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };

  const handleMcpGet = async (req: Request, res: Response): Promise<void> => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    if (!sessionId) {
      jsonRpcError(res, 400, -32000, 'Bad Request: Mcp-Session-Id header is required.');
      return;
    }
    const entry = sessions.get(sessionId);
    if (!entry) {
      jsonRpcError(res, 404, -32000, 'Bad Request: No valid session ID provided.');
      return;
    }
    try {
      await entry.transport.handleRequest(req, res);
    } catch (error) {
      log(`[vizpex-http] /mcp GET error: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error.');
    }
  };

  const handleMcpDelete = async (req: Request, res: Response): Promise<void> => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    if (!sessionId) {
      jsonRpcError(res, 400, -32000, 'Bad Request: Mcp-Session-Id header is required.');
      return;
    }
    const entry = sessions.get(sessionId);
    if (!entry) {
      jsonRpcError(res, 404, -32000, 'Bad Request: No valid session ID provided.');
      return;
    }
    try {
      await entry.transport.handleRequest(req, res);
    } catch (error) {
      log(`[vizpex-http] /mcp DELETE error: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error.');
    } finally {
      await closeSession(sessionId);
    }
  };

  app.post('/mcp', ...mcpMiddleware, (req: Request, res: Response) => {
    void handleMcpPost(req, res);
  });
  app.get('/mcp', ...mcpMiddleware, (req: Request, res: Response) => {
    void handleMcpGet(req, res);
  });
  app.delete('/mcp', ...mcpMiddleware, (req: Request, res: Response) => {
    void handleMcpDelete(req, res);
  });

  // JSON error handler for malformed bodies (Express 5 forwards body-parser errors here).
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 500;
    res.status(status >= 400 && status < 600 ? status : 500).json({
      ok: false,
      code: status === 400 ? 'BAD_REQUEST' : 'SERVER_ERROR',
      message: status === 400 ? 'The request body could not be parsed.' : 'Unexpected server error.',
    });
  });

  let closed = false;
  return {
    app,
    oauth,
    authEnabled,
    publicUrl,
    mcpUrl,
    resourceMetadataUrl,
    sessionCount: () => sessions.size,
    close: async () => {
      if (closed) return;
      closed = true;
      const ids = [...sessions.keys()];
      await Promise.all(ids.map((id) => closeSession(id)));
      if (oauth) await oauth.flush();
    },
  };
}

export interface StartedHttpServer {
  server: NodeHttpServer;
  app: VizpexHttpApp;
  host: string;
  port: number;
  publicUrl: string;
  mcpUrl: string;
  close(): Promise<void>;
}

export interface StartHttpServerOptions extends HttpAppOptions {
  /** Requested port; 0 asks the OS for a free port (useful for tests). */
  port?: number;
}

/**
 * Start listening on the configured host/port. When port 0 is requested the
 * final origin is re-derived from the bound port (OAuth metadata is rebuilt
 * with the real port so discovery URLs are correct).
 */
export async function startHttpServer(gateway: VizpexGateway, config: VizpexConfig, options: StartHttpServerOptions = {}): Promise<StartedHttpServer> {
  const host = options.host ?? config.httpHost;
  const requestedPort = options.port ?? config.httpPort;
  const log = options.log ?? ((message: string) => process.stderr.write(`${message}\n`));

  let app: VizpexHttpApp = createHttpApp(gateway, config, { ...options, host, port: requestedPort });
  const listen = (application: Express, port: number): Promise<NodeHttpServer> =>
    new Promise((resolve, reject) => {
      const server = createNodeServer(application);
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve(server);
      });
    });

  let server = await listen(app.app, requestedPort);
  const address = server.address() as AddressInfo | null;
  let actualPort = address && typeof address === 'object' ? address.port : requestedPort;

  if (requestedPort === 0 && !options.publicUrl && !config.publicUrl) {
    // Port 0: the origin baked into OAuth metadata used placeholder port 0. Rebuild with the real port.
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    app = createHttpApp(gateway, config, { ...options, host, port: actualPort });
    server = await listen(app.app, actualPort);
    const rebound = server.address() as AddressInfo | null;
    actualPort = rebound && typeof rebound === 'object' ? rebound.port : actualPort;
  }

  const close = async (): Promise<void> => {
    await app.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      const maybeCloseAll = (server as NodeHttpServer & { closeAllConnections?: () => void }).closeAllConnections;
      maybeCloseAll?.call(server);
    });
  };

  log(`[vizpex-http] listening on ${app.publicUrl} (MCP: ${app.mcpUrl}, auth: ${app.authEnabled ? 'oauth2.1+pkce' : 'disabled'})`);
  return {
    server,
    app,
    host,
    port: actualPort,
    publicUrl: app.publicUrl,
    mcpUrl: app.mcpUrl,
    close,
  };
}

/** Locate a free TCP port on the given host (used by tests and the CLI when port 0 is requested). */
export async function findFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNodeServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const address = probe.address() as AddressInfo | null;
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Absolute path to the bundled documentation directory (used by CLI help links). */
export const DOCS_DIR = paths.docs;
