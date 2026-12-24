# Multi-stage build for efficient container size
FROM node:22-alpine AS builder

ARG VERSION="unknown"
ARG COMMIT_SHA="unknown"
ARG BUILD_DATE="unknown"

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-alpine AS production

RUN apk -U upgrade --no-cache

RUN addgroup -g 1001 -S bridge && \
    adduser -S bridge -u 1001 -G bridge

WORKDIR /app

# Apache-2.0 asks that anyone who gets the image also gets the licence and notices.
COPY LICENSE NOTICE ./

COPY --from=builder /app/package.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules

RUN chown -R bridge:bridge /app

# Remove bundled npm/npx from the runtime image - not needed at runtime; CMD
# runs node directly, and this trims a class of Trivy findings against npm's
# own bundled dependencies in the base image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

USER bridge

# stdio only: the Cititec MCP host runs one container per connection
# (docker run --rm -i) with the service's env file
# (N8N_MCP_URL, N8N_MCP_TOKEN; optional N8N_MCP_READ_TOOLS, N8N_MCP_TIMEOUT_MS). There is no HTTP listener.
ENV NODE_ENV=production
ENV LOG_LEVEL=info
ENV MCP_TRANSPORT=stdio

CMD ["node", "dist/index.js"]

ARG VERSION="unknown"
ARG COMMIT_SHA="unknown"
ARG BUILD_DATE="unknown"

LABEL version="${VERSION}"
LABEL description="n8n MCP bridge - stdio MCP server passing calls to n8n's instance-level MCP server"
LABEL org.opencontainers.image.title="n8n-mcp-bridge"
LABEL org.opencontainers.image.description="stdio MCP server that passes calls through to n8n's instance-level MCP server (Streamable HTTP, bearer token) with n8n_ names, read/write marking and untrusted-data wrapping"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.revision="${COMMIT_SHA}"
LABEL org.opencontainers.image.source="https://github.com/Cititec-Pty-Ltd/n8n-mcp-bridge"
LABEL org.opencontainers.image.vendor="Cititec Pty Ltd"
LABEL org.opencontainers.image.licenses="Apache-2.0"
