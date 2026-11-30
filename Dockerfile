# Multi-stage image for the web server and ingest worker.
# The web process is published only on the host loopback by docker-compose;
# NGINX on the host is the public TLS/HTTP3 listener.

FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
WORKDIR /app
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321 \
    DATABASE_PATH=/data/jobs.db

# Chromium is only used by the Playwright browser lane. The HTTP path and the
# web server do not need it, but one image keeps compose simple.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/browser-profile \
 && chown -R node:node /data

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/src ./src
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/worker ./worker
COPY --from=build --chown=node:node /app/db ./db
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/package-lock.json ./package-lock.json
COPY --from=build --chown=node:node /app/tsconfig.json ./tsconfig.json
COPY --from=build --chown=node:node /app/astro.config.mjs ./astro.config.mjs

USER node
EXPOSE 4321
CMD ["node", "dist/server/entry.mjs"]
