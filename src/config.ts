/** A missing or malformed setting. The message names the key, never its value. */
export class ConfigError extends Error {}

export interface BridgeConfig {
  /** n8n's instance-level MCP endpoint, e.g. http://172.16.40.18:5678/mcp-server/http */
  url: URL;
  /** n8n MCP access token (Settings > Instance-level MCP). Sent as a bearer token, never logged. */
  token: string;
  /** Upstream tool names that only read; every other tool is marked as a write. */
  readTools: Set<string>;
  /** Per-call timeout for the upstream, in milliseconds. */
  timeoutMs: number;
  /** Largest single answer passed on, in bytes. */
  maxResponseBytes: number;
}

/** Prefix that keeps n8n's generic tool names (search_workflows, ...) apart from other services'. */
export const PREFIX = 'n8n_';
export const DEFAULT_READ_TOOLS = ['search_workflows', 'get_workflow_details'];
const DEFAULT_TIMEOUT_MS = 120_000;
/** The Cititec gateway discards a reply over 8 MB, so stop a little below it. */
const DEFAULT_MAX_RESPONSE_MB = 7;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const rawUrl = (env.N8N_MCP_URL || '').trim();
  if (!rawUrl) throw new ConfigError('N8N_MCP_URL is not set');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ConfigError('N8N_MCP_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError('N8N_MCP_URL must be http or https');
  if (url.username || url.password) throw new ConfigError('N8N_MCP_URL must not hold credentials; use N8N_MCP_TOKEN');

  const token = (env.N8N_MCP_TOKEN || '').trim();
  if (!token) throw new ConfigError('N8N_MCP_TOKEN is not set');
  if (/\s/.test(token)) throw new ConfigError('N8N_MCP_TOKEN contains whitespace');

  const list = env.N8N_MCP_READ_TOOLS === undefined ? DEFAULT_READ_TOOLS
    : env.N8N_MCP_READ_TOOLS.split(',').map((s) => s.trim()).filter(Boolean);
  for (const t of list) {
    if (!/^[A-Za-z0-9_.-]+$/.test(t)) throw new ConfigError('N8N_MCP_READ_TOOLS holds an invalid tool name');
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (env.N8N_MCP_TIMEOUT_MS !== undefined && env.N8N_MCP_TIMEOUT_MS !== '') {
    timeoutMs = Number(env.N8N_MCP_TIMEOUT_MS);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) {
      throw new ConfigError('N8N_MCP_TIMEOUT_MS must be a whole number from 1000 to 600000');
    }
  }
  let maxMb = DEFAULT_MAX_RESPONSE_MB;
  if (env.N8N_MCP_MAX_RESPONSE_MB !== undefined && env.N8N_MCP_MAX_RESPONSE_MB !== '') {
    maxMb = Number(env.N8N_MCP_MAX_RESPONSE_MB);
    if (!Number.isInteger(maxMb) || maxMb < 1 || maxMb > 50) {
      throw new ConfigError('N8N_MCP_MAX_RESPONSE_MB must be a whole number from 1 to 50');
    }
  }
  return { url, token, readTools: new Set(list), timeoutMs, maxResponseBytes: maxMb * 1024 * 1024 };
}
