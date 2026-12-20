import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig } from './config.js';
import { createServer, SERVER_VERSION } from './server.js';
import { httpConnect, Upstream } from './upstream.js';
import { logger } from './utils/logger.js';

// A missing or malformed setting stops the server at once, naming the key (never a value).
// n8n is not contacted until the first request.
let cfg;
try {
  cfg = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    logger.error(`Configuration error: ${err.message}`);
    process.exit(78);
  }
  throw err;
}

const upstream = new Upstream(httpConnect(cfg, SERVER_VERSION), cfg.url.host);
const server = createServer(cfg, upstream);
await server.connect(new StdioServerTransport());
logger.info('n8n MCP bridge started (stdio)', { upstream: `${cfg.url.host}${cfg.url.pathname}`, readTools: [...cfg.readTools] });

const stop = async () => { await upstream.close(); process.exit(0); };
// When the client goes (stdin closes), answers still in flight get a few seconds, then the process ends.
process.stdin.on('end', () => { setTimeout(stop, 5000).unref(); });
process.on('SIGTERM', stop);
