# Security model

This service is designed to sit behind a TLS reverse proxy (NGINX in the
reference deployment). The Node process must never be reachable from the
internet directly.

## Network boundary

| Process | Listens on | Public? |
| --- | --- | --- |
| NGINX container | host `:80`, `:443/tcp`, `:443/udp` (HTTP/3) | yes |
| Astro/Node web | `0.0.0.0:4321` **inside the Compose network only** | **no** |
| SQLite | file under `DATABASE_PATH` | **no** |
| Worker / `ingest` / `sources:check` | no listener | **no** |

- `HOST=127.0.0.1` is the default in `.env.example` and the bare-Node
  deployment. Docker overrides it to `0.0.0.0` **inside** the container; the
  `web` and `worker` services publish **no host ports**. NGINX reaches the app
  as `web:4321` over the private Compose network.
- Only NGINX publishes host ports. Firewall the host: allow 80/443 (TCP and UDP
  443 for HTTP/3); deny 4321, 22 unless strictly needed.
- `data/` (or the production DB directory) should be `0700` and owned by the
  service user. Never place it under a served static directory.
- The worker and ingest scripts are CLI-only; they expose no HTTP routes.
- `/api/health` is for the container healthcheck. The reference NGINX config
  denies it to external clients; do not publish the web port to monitor it.

## Application controls

- **Host allowlist**: requests whose `Host` is neither `SITE_URL`'s host nor
  `TRUSTED_HOSTS` are rejected with `421 Misdirected Request`. For direct local
  checks, add the loopback host to `TRUSTED_HOSTS`; behind NGINX the public
  `Host` is enough.
- **Origin/CSRF**: Astro `security.checkOrigin` protects on-demand form posts;
  the JSON push endpoints also validate `Origin`.
- **CSP**: Astro emits script/style hashes and the app appends
  `frame-ancestors 'none'`. No inline event handlers, `eval`, external scripts
  or external fonts are allowed.
- **Headers**: `X-Content-Type-Options`, `X-Frame-Options: DENY`,
  `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, HSTS when the request is
  HTTPS.
- **Push endpoints**: only HTTPS endpoints on known push-service hosts are
  stored, with bounded key lengths. This prevents using the worker as an SSRF
  proxy.
- **Scraped content**: adapters only fetch registry endpoints; descriptions are
  stripped to plain text and never rendered with `set:html`.
- **SQL**: every query is parameterized; FTS user text is quoted, never pasted
  into `MATCH`.
- **Secrets**: `.env` is gitignored; logs never contain push endpoints or
  scraped personal data. VAPID private keys stay server-side.

## Reverse proxy requirements

Use the example in [`deploy/nginx.conf`](../deploy/nginx.conf). In short:

- Terminate TLS 1.2/1.3 and enable HTTP/3 (`listen 443 quic reuseport`).
- Pass `Host`, `X-Real-IP`, `X-Forwarded-For` and `X-Forwarded-Proto`.
- Disable response buffering and set a long read timeout for
  `/api/events` (SSE).
- Limit request bodies (`64k`) and rate-limit push subscription writes.
- Do not proxy `/\.` or expose the Node port. In Docker, name the upstream
  `web:4321`; in a host install, use `127.0.0.1:4321`.

## Deployment checklist

Docker stack (production path):

```sh
mkdir -p certs certbot-www
# put fullchain.pem and privkey.pem in certs/
cp .env.example .env
# HOST is set by compose; set SITE_URL, CONTACT_EMAIL, VAPID keys
docker compose up -d --build
docker compose ps        # only nginx publishes 80/443
```

Bare Node (no container):

```sh
npm ci
npm run db:migrate
npm run check && npm test && npm run build
# .env:
#   HOST=127.0.0.1
#   SITE_URL=https://jobs.example.com
#   TRUSTED_HOSTS=            # usually empty
npm run worker                # supervised by systemd/container
node dist/server/entry.mjs    # or the Astro node entry, loopback only
```

On Fedora Server with the Docker stack, SELinux needs no
`httpd_can_network_connect` boolean: NGINX and the app communicate over the
Compose network. Keep the `:Z` labels on the NGINX config and certificate bind
mounts (already in `docker-compose.yml`). The boolean is only for a
host-installed NGINX proxying to `127.0.0.1:4321`.

Verify from outside and inside:

```sh
curl -I https://jobs.example.com/
docker compose ps
docker compose exec web node --import tsx scripts/healthcheck.ts
ss -ltnp | grep -E ':80|:443'    # NGINX only
ss -ltnp | grep 4321             # must be empty
```

If `/api/health` is reachable publicly, fix the proxy before launch. On SELinux
denials, inspect `sudo ausearch -m avc -ts recent`; do not switch SELinux off.
