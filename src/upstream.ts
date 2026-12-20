import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { BridgeConfig } from './config.js';
import { logger } from './utils/logger.js';

export type Connect = () => Promise<Client>;

/** The real upstream: n8n's MCP endpoint over Streamable HTTP with the bearer token. */
export function httpConnect(cfg: BridgeConfig, version: string): Connect {
  return async () => {
    const client = new Client({ name: 'cititec-n8n-mcp-bridge', version });
    const transport = new StreamableHTTPClientTransport(cfg.url, {
      requestInit: { headers: { Authorization: `Bearer ${cfg.token}` } },
    });
    await client.connect(transport);
    return client;
  };
}

/**
 * One upstream session, opened on first use. A call that fails because the connection broke opens a new
 * session and is tried once more; a tool error from n8n is returned as it is.
 */
export class Upstream {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;

  constructor(private readonly connect: Connect, private readonly where: string) {}

  private async get(): Promise<Client> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = this.connect().then(
        (c) => { this.client = c; this.connecting = null; return c; },
        (e) => { this.connecting = null; throw e; },
      );
    }
    return this.connecting;
  }

  private async reset(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c) await c.close().catch(() => undefined);
  }

  async use<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.get());
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      logger.warn('n8n MCP connection failed; reconnecting once', { where: this.where, error: (err as Error).message });
      await this.reset();
      try {
        return await fn(await this.get());
      } catch (err2) {
        if (isConnectionError(err2)) await this.reset();
        throw err2;
      }
    }
  }

  async close(): Promise<void> {
    await this.reset();
  }
}

/** Network or session failures (worth one reconnect), as opposed to MCP errors answered by n8n. */
export function isConnectionError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; cause?: { code?: unknown } };
  const code = String(e?.code ?? e?.cause?.code ?? '');
  if (/^(ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|EPIPE|UND_ERR_[A-Z_]+)$/.test(code)) return true;
  const msg = String(e?.message ?? '');
  return /fetch failed|socket hang up|Not connected|Connection closed|session not found|HTTP 404/i.test(msg);
}
