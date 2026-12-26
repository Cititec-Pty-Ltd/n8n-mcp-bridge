# n8n MCP bridge

A small stdio MCP server that passes calls through to **n8n's instance-level MCP server** (Streamable HTTP,
bearer token), so n8n can be a service on the Cititec MCP host like the other systems: per-person grants,
Teams approval for writes, and the usage audit. n8n's MCP endpoint stays on the LAN; nothing is published
through the Cloudflare tunnel.

What it adds on top of n8n's own server:

- **Names:** every n8n tool gets the prefix `n8n_` (`search_workflows` becomes `n8n_search_workflows`), so it
  cannot clash with another service's tools in the all-services connector.
- **Read or write:** tools named in `N8N_MCP_READ_TOOLS` (default `search_workflows`, `get_workflow_details`)
  are marked read-only; **every other tool, including any n8n adds later, is marked as a write**. On the host,
  the read and write lists in `control.json` decide what is offered and what needs approval.
- **Untrusted data:** text from n8n is wrapped in `<n8n-data>`, with any closing tag inside it escaped.
  Structured-only answers are shown as wrapped JSON.
- **Connection:** n8n is contacted on the first request, not at start-up. Opening the connection is tried
  twice. If it drops after a call was sent, a read is sent again on a new connection, but **a write is never
  sent twice**: the error says it may or may not have run, so check the workflow's executions in n8n. Errors
  name the host, never the token, and any text from n8n in them is wrapped as untrusted data.

Only workflows marked **Available in MCP** in n8n are visible to n8n's MCP server.

## Settings

| Variable | Required | Default | Meaning |
|----------|----------|---------|---------|
| `N8N_MCP_URL` | yes | | n8n's instance-level MCP endpoint, e.g. `http://172.16.40.18:5678/mcp-server/http` |
| `N8N_MCP_TOKEN` | yes | | n8n > Settings > Instance-level MCP > access token. Sent as `Authorization: Bearer`, never logged |
| `N8N_MCP_READ_TOOLS` | no | `search_workflows,get_workflow_details` | Upstream tool names that only read |
| `N8N_MCP_TIMEOUT_MS` | no | `120000` | Per-call timeout (1000 to 600000) |
| `N8N_MCP_MAX_RESPONSE_MB` | no | `7` | Largest single answer passed on, in MB (1 to 50). Past it the download is stopped and the caller is told how to ask for less. The Cititec gateway discards replies over 8 MB |

A missing or malformed setting stops the server with exit code 78 and a message naming the key.

## Run

```bash
docker run --rm -i --env-file /etc/mcp/n8n-rw.env ghcr.io/cititec-pty-ltd/n8n-mcp-bridge:<version>
```

## Develop

```bash
npm ci
npm run lint && npm test && npm run build
```

Commit messages follow Conventional Commits; a merge to `main` releases with semantic-release and pushes
the image to `ghcr.io/cititec-pty-ltd/n8n-mcp-bridge`.
