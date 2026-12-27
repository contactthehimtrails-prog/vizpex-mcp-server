/**
 * @vizpex/mcp-server — public library entry point.
 *
 * The package ships three ways to consume it:
 *   1. CLI binary `vizpex-mcp` (stdio by default, `http` for Streamable HTTP + OAuth 2.1).
 *   2. MCP server factory: `createVizpexServer(createGateway(loadConfig()))`.
 *   3. Library exports for embedding the gateway, registry, adapters, presets or media runner.
 */
export { VERSION, CLI_BANNER, PACKAGE_NAME } from './version.js';
export { paths, scriptPath, PACKAGE_ROOT } from './paths.js';
export {
  loadConfig,
  resolveProfile,
  expandHome,
  parseIntEnv,
  boolEnv,
  PROFILE_RANK,
  type VizpexConfig,
  type CapabilityProfile,
  type LoadConfigOptions,
} from './config.js';

export {
  createVizpexServer,
} from './server.js';

export {
  VizpexGateway,
  createGateway,
  type VizpexGatewayOptions,
  type InvokeToolInput,
  type InvokeToolSuccess,
  type InvokeToolFailure,
} from './gateway/gateway.js';
export {
  VizpexOAuthProvider,
  OAUTH_SCOPES,
  OAUTH_CALLBACK_PATH,
  renderConsentPage,
  renderMessagePage,
  type VizpexOAuthOptions,
  type ConsentView,
  type ConsentDecision,
} from './gateway/oauth.js';
export {
  createHttpApp,
  startHttpServer,
  findFreePort,
  isLoopbackHost,
  type HttpAppOptions,
  type VizpexHttpApp,
  type StartedHttpServer,
  type StartHttpServerOptions,
} from './gateway/http.js';

export {
  STATIC_RESOURCE_URIS,
  RESOURCE_TEMPLATES,
  RESOURCE_CATALOG,
  registerVizpexResources,
  type ResourceRegistrationInfo,
} from './prompts/resources.js';
export {
  PROMPT_CATALOG,
  registerVizpexPrompts,
  type PromptRegistrationInfo,
} from './prompts/prompts.js';

export * from './registry/index.js';
export * from './adapter/index.js';
export * from './media/index.js';
export * from './assets/index.js';
export * from './presets/index.js';
export * from './safety/index.js';
export * from './workflows/refclone.js';
export * from './util/result.js';
export * from './util/fs.js';
