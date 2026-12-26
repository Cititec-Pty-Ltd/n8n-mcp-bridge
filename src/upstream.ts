import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { BridgeConfig } from './config.js';
import { limitFetch } from './limit-fetch.js';
import { logger } from './utils/logger.js';

export type Connect = () => Promise<Client>;

/** The real upstream: n8n's MCP endpoint over Streamable HTTP with the bearer token. */
export function httpConnect(cfg: BridgeConfig, version: string): Connect {
  return async () => {
    const client = new Client({ name: 'cititec-n8n-mcp-bridge', version });
    const transport = new StreamableHTTPClientTransport(cfg.url, {
      requestInit: { headers: { Authorization: `Bearer ${cfg.token}` } },
      fetch: limitFetch(cfg.maxResponseBytes),
    });
    await client.connect(transport);
    return client;
  };
}

/**
 * One upstream session, opened on first use. Opening it is tried twice (nothing has been sent yet). A call
 * that fails because the connection broke is sent again on a new session only when `replay` is true (reads);
 * a write is never sent twice, because n8n may already have run it. A tool error from n8n is returned as it is.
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

  /** Drops FAILED (default: the current session). A newer session another call already opened is kept. */
  private async reset(failed: Client | null = this.client): Promise<void> {
    if (failed && this.client === failed) this.client = null;
    if (failed) await failed.close().catch(() => undefined);
  }

  private async open(): Promise<Client> {
    try {
      return await this.get();
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      logger.warn('n8n MCP connect failed; trying once more', { where: this.where, error: (err as Error).message });
      return await this.get();
    }
  }

  async use<T>(fn: (c: Client) => Promise<T>, opts: { replay: boolean }): Promise<T> {
    const client = await this.open();
    try {
      return await fn(client);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      await this.reset(client);
      if (!opts.replay) throw new SentButUnanswered(err);
      logger.warn('n8n MCP connection dropped; sending the read again', { where: this.where, error: (err as Error).message });
      const second = await this.open();
      try {
        return await fn(second);
      } catch (err2) {
        if (isConnectionError(err2)) await this.reset(second);
        throw err2;
      }
    }
  }

  async close(): Promise<void> {
    await this.reset();
  }
}

/** A write was sent and the connection broke before n8n answered: it may or may not have run. */
export class SentButUnanswered extends Error {
  constructor(readonly cause: unknown) {
    super(`connection lost after the call was sent (${(cause as Error)?.message ?? String(cause)})`);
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
