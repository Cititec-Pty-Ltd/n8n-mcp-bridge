import { createServer as createHttpServer, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../config.js';
import { limitFetch } from '../limit-fetch.js';
import { createServer } from '../server.js';
import { httpConnect, Upstream } from '../upstream.js';

const MB = 1024 * 1024;
let http: HttpServer | undefined;
afterEach(() => { http?.closeAllConnections(); http?.close(); http = undefined; });

/** An n8n-like MCP endpoint. The tool's `size` argument (bytes) sets how much text it answers with. */
async function n8n(kind: 'sse' | 'json') {
  const seen = { calls: 0, gets: 0, sent: 0 };
  http = createHttpServer(async (req, res) => {
    if (req.method !== 'POST') { seen.gets++; res.writeHead(405).end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const m = JSON.parse(raw);
    if (m.id === undefined) { res.writeHead(202).end(); return; }
    const type = kind === 'sse' ? 'text/event-stream' : 'application/json';
    const [pre, post] = kind === 'sse' ? ['id: e1\nevent: message\ndata: ', '\n\n'] : ['', ''];
    res.writeHead(200, { 'content-type': type });
    if (m.method === 'initialize') {
      const result = { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'n8n', version: '0' } };
      res.end(pre + JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + post);
      return;
    }
    seen.calls++;
    const [head, tail] = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: '@@' }] } }).split('@@');
    res.write(pre + head);
    await fill(res, m.params.arguments.size, seen);
    if (!res.destroyed) res.end(tail + post);
  });
  await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp` };
}

async function fill(res: ServerResponse, size: number, seen: { sent: number }) {
  const chunk = 'x'.repeat(64 * 1024);
  for (let left = size; left > 0 && !res.destroyed; left -= chunk.length) {
    seen.sent += Math.min(left, chunk.length);
    if (!res.write(chunk.slice(0, left))) {
      await new Promise<void>((r) => { res.once('drain', r); res.once('close', r); });
    }
  }
}

async function bridge(url: string) {
  const cfg = loadConfig({ N8N_MCP_URL: url, N8N_MCP_TOKEN: 't', N8N_MCP_MAX_RESPONSE_MB: '1', N8N_MCP_READ_TOOLS: 'get_workflow_execution' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(cfg, new Upstream(httpConnect(cfg, '0'), 'test')).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return async (name: string, size: number) => {
    const r = await client.callTool({ name, arguments: { size } });
    return { isError: r.isError, text: (r.content as { text: string }[])[0].text };
  };
}

describe.each(['sse', 'json'] as const)('answers over the limit (%s)', (kind) => {
  it('stops the download, says how to ask for less, and the session keeps working', async () => {
    const { seen, url } = await n8n(kind);
    const call = await bridge(url);
    const big = await call('n8n_get_workflow_execution', 200 * MB);
    expect(big.isError).toBe(true);
    expect(big.text).toMatch(/over 1 MB, too large to return\. Ask for less/);
    expect(seen.sent).toBeLessThan(50 * MB);
    const getsBefore = seen.gets;
    const small = await call('n8n_get_workflow_execution', 1000);
    expect(small.isError).toBeUndefined();
    expect(small.text).toContain('x'.repeat(1000));
    expect(seen.calls).toBe(2);
    expect(seen.gets).toBe(getsBefore);
  });

  it('passes on an answer just under the limit whole', async () => {
    const { url } = await n8n(kind);
    const r = await (await bridge(url))('n8n_get_workflow_execution', MB - 1000);
    expect(r.isError).toBeUndefined();
    expect(r.text.match(/x/g)).toHaveLength(MB - 1000);
  });

  it('a write is sent once and is said to have perhaps run', async () => {
    const { seen, url } = await n8n(kind);
    const r = await (await bridge(url))('n8n_execute_workflow', 5 * MB);
    expect(r.text).toMatch(/may have run: check the workflow's executions/);
    expect(seen.calls).toBe(1);
  });
});

describe('limitFetch', () => {
  const post = { method: 'POST', body: '{"jsonrpc":"2.0","id":7,"method":"tools/call"}' };
  const answer = (chunks: string[]) => async () => new Response(
    new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(Buffer.from(x)); c.close(); } }),
    { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });

  it('counts each event on its own, with event ends split over chunks', async () => {
    const chunks = ['data: aaaa\n', '\ndata: bbbb\r\n\r', '\ndata: cccc\n\nda', 'ta: dddd\n\n'];
    expect(await (await limitFetch(24, answer(chunks))('http://x', post)).text()).toBe(chunks.join(''));
  });

  it('finds an event end that arrives one byte at a time', async () => {
    const text = 'data: aaaaaaaa\r\n\r\ndata: bbbbbbbb\n\ndata: cccccccc\r\n\r\n';
    expect(await (await limitFetch(24, answer([...text]))('http://x', post)).text()).toBe(text);
  });

  it('keeps the events before the oversized one and answers under the same id', async () => {
    const text = await (await limitFetch(40, answer(['data: progress\n\n', 'data: ', 'y'.repeat(60), '\n\n']))('http://x', post)).text();
    expect(text).toMatch(/^data: progress\n\nevent: message\ndata: \{"jsonrpc":"2\.0","id":7,"result"/);
    expect(text).not.toContain('yyy');
  });

  it('leaves other requests alone', async () => {
    const r = new Response('z'.repeat(100));
    expect(await limitFetch(10, async () => r)('http://x', { method: 'GET' })).toBe(r);
  });
});

describe('N8N_MCP_MAX_RESPONSE_MB', () => {
  const env = { N8N_MCP_URL: 'http://h/', N8N_MCP_TOKEN: 't' };
  it('defaults to 7 and takes 1 to 50', () => {
    expect(loadConfig(env).maxResponseBytes).toBe(7 * MB);
    expect(loadConfig({ ...env, N8N_MCP_MAX_RESPONSE_MB: '2' }).maxResponseBytes).toBe(2 * MB);
    for (const v of ['0', '51', '1.5', 'x']) expect(() => loadConfig({ ...env, N8N_MCP_MAX_RESPONSE_MB: v })).toThrow(ConfigError);
  });
});
