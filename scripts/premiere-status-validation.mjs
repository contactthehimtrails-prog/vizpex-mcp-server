// A readiness result is valid only at the explicitly read-only boundary.
export function isVerifiedReadOnlyConnection(data) {
  if (!data || typeof data !== 'object' || data.ok === false) return false;
  const result = data.data ?? data;
  return Boolean(result && result.schemaVersion === 'premiere-pro-mcp.first-run.v1' &&
    result.overall === 'ready' && result.safeCheck?.readOnly === true &&
    result.safeCheck?.mutatesProject === false);
}
