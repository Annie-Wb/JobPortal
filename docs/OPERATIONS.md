# Operations

Operational runbook for Lund CE Jobs. Security boundaries and headers are in
[`SECURITY.md`](SECURITY.md); source rules are in [`SOURCES.md`](SOURCES.md).

## 1. Configuration

The web process and worker share one `.env` and one SQLite file.

| Variable | Purpose |
| --- | --- |
| `DATABASE_PATH` | Absolute path in production, e.g. `/var/lib/jobportal/jobs.db`. The parent must exist and be writable. |
| `HOST` | `127.0.0.1` for the bare Node deployment. Docker overrides this to `0.0.0.0` **inside** the container; the web service has no host port and is reached only as `web:4321` by the NGINX container. |
| `PORT` | `4321` |
| `SITE_URL` | Public HTTPS origin, no trailing slash or path. Must match the reverse-proxy `Host`. |
| `TRUSTED_HOSTS` | Comma-separated extra Host values (e.g. `www.example.com`). Empty normally. |
| `CONTACT_EMAIL` | Address shown on `/about` for corrections/takedown. Set before launch. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push identity. See §3. |
| `INGEST_USER_AGENT` | Identifiable crawler UA with a contact URL. |
| `BROWSER_BACKEND` | `browse` locally, `playwright` in the server image. |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | `/usr/bin/chromium` in the Docker image. |
| `BROWSER_TIMEOUT_MS` | Browser page timeout, default `45000`. |

Never commit `.env`; use `chmod 600 .env`. Keep the database directory `0700`
and owned by the service user.

## 2. Deploy

### Docker (recommended)

```sh
mkdir -p certs certbot-www
# put fullchain.pem and privkey.pem in certs/ (see NGINX / TLS below)
cp .env.example .env
# edit .env: SITE_URL, CONTACT_EMAIL, VAPID keys, INGEST_USER_AGENT
# edit deploy/nginx.conf: server_name, if the domain differs
docker compose up -d --build
docker compose ps
docker compose logs -f nginx
```

The stack has four services:

| Service | Host ports | Purpose |
| --- | --- | --- |
| `nginx` | `80`, `443/tcp`, `443/udp` | Public TLS/HTTP3 entrypoint. |
| `web` | none | Astro SSR; reachable only as `web:4321` on the Compose network. |
| `worker` | none | Ingest scheduler. |
| `migrate` | none | One-shot migration runner. |

The `migrate` service runs `scripts/migrate.ts` once and must exit successfully
before `web` or `worker` starts. The named volume `jobportal-data` is mounted at
`/data`; web and worker see `/data/jobs.db`. NGINX waits for the web healthcheck
and resolves the current `web` container through Docker DNS, so recreating
`web` does not require editing an IP address.

Check:

```sh
docker compose ps
docker compose exec web node --import tsx scripts/healthcheck.ts
ss -ltnp | grep -E ':80|:443'    # NGINX only
ss -ltnp | grep 4321             # must be empty (no host publish)
```

`/data` is writable by the image's `node` user. If a host bind-mount is used
instead of the named volume, fix ownership and add `:Z` (see SELinux below).

### Bare Node + systemd

```sh
npm ci
npm run push:keys        # first deployment only
cp .env.example .env
chmod 600 .env
npm run db:migrate
npm run check && npm test && npm run build
```

Create two systemd units with the same `EnvironmentFile` and
`WorkingDirectory=/srv/jobportal`:

```ini
[Service]
User=jobportal
WorkingDirectory=/srv/jobportal
EnvironmentFile=/etc/jobportal/jobportal.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node dist/server/entry.mjs
Restart=always
```

Worker:

```ini
[Service]
User=jobportal
WorkingDirectory=/srv/jobportal
EnvironmentFile=/etc/jobportal/jobportal.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --import tsx worker/index.ts
Restart=always
```

Start `jobportal-web` after `jobportal-migrate` (or run `npm run db:migrate`
once). Do not run `npm run dev` in production.

### Fedora Server / SELinux

The reference deployment is Fedora Server with SELinux enforcing. Install the
host packages:

```sh
sudo dnf install nginx certbot python3-certbot-nginx docker docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # log out/in, or run compose with sudo
getenforce                        # expect Enforcing
```

**Docker NGINX does not need `httpd_can_network_connect`:** the proxy connection
stays inside the Compose network (`nginx` → `web:4321`), not through host
loopback. The boolean is only for a host-installed NGINX:

```sh
# only for host-installed NGINX
sudo setsebool -P httpd_can_network_connect 1
getsebool httpd_can_network_connect   # httpd_can_network_connect --> on
```

The Compose file already uses SELinux labels for the two NGINX bind mounts:

```yaml
- ./deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro,Z
- ./certs:/etc/nginx/certs:ro,Z
```

If you add a host bind mount for the database instead of the named volume, also
add `:Z`; Docker's named volume `jobportal-data` is labelled automatically:

```yaml
volumes:
  - ./data:/data:Z
```

and make the directory writable by the image's `node` user (UID 1000):

```sh
sudo chown -R 1000:1000 ./data
```

For the bare-Node/systemd deployment, keep the code and DB under the service
user's directories and run:

```sh
sudo restorecon -Rv /srv/jobportal /var/lib/jobportal
```

If the NGINX config or certificates are denied, relabel the host copies:

```sh
sudo restorecon -Rv deploy certs
```

If a service fails with `status=203/EXEC`, a permission error or an SELinux
denial, inspect:

```sh
journalctl -u jobportal-web -n 100 --no-pager
sudo ausearch -m avc -ts recent
```

Do not disable SELinux; fix the label/boolean instead.

### NGINX / TLS / HTTP3

NGINX runs as the `nginx` Compose service (`nginx:1.27-alpine`) and proxies to
the service name `web:4321` over the private Compose network. The config is
[`../deploy/nginx.conf`](../deploy/nginx.conf), mounted at
`/etc/nginx/conf.d/default.conf`. Do not install host NGINX for this path.

1. Set the domain in the config:

```sh
sed -i 's/jobs\.example\.com/your.domain/g' deploy/nginx.conf
```

2. Obtain a certificate on the host (stop the stack if using standalone Certbot),
   then copy the two files:

```sh
mkdir -p certs certbot-www
# initial issuance: stop the stack and use standalone, or use DNS-01/external
sudo certbot certonly --standalone -d your.domain
sudo cp /etc/letsencrypt/live/your.domain/fullchain.pem certs/fullchain.pem
sudo cp /etc/letsencrypt/live/your.domain/privkey.pem certs/privkey.pem
sudo chmod 600 certs/privkey.pem
```

3. Start the stack and verify:

```sh
docker compose up -d --build
docker compose ps
docker compose exec nginx nginx -t
curl -I http://your.domain/                 # 301 to HTTPS
curl -kI https://your.domain/               # 200
curl -k --http3-only https://your.domain/ -o /dev/null -w '%{http_version} %{http_code}\n'
```

Certificates are bind-mounted read-only at `/etc/nginx/certs`; the read-only
`certbot-www` directory is mounted at `/var/www/certbot` for HTTP-01 renewals.
Renew while the stack is running, then copy the renewed files and restart NGINX:

```sh
sudo certbot renew --webroot -w "$PWD/certbot-www"
sudo cp /etc/letsencrypt/live/your.domain/fullchain.pem certs/fullchain.pem
sudo cp /etc/letsencrypt/live/your.domain/privkey.pem certs/privkey.pem
docker compose restart nginx
```

A Certbot deploy hook can do the copy/restart for every renewal.

The official `nginx:1.27-alpine` image includes `--with-http_v3_module`. If you
change the image, verify before enabling the QUIC listeners:

```sh
docker compose exec nginx nginx -V 2>&1 | tr ' ' '\n' | grep http_v3_module
```

If it is absent, use an image built with HTTP/3 or remove the `quic` listeners
and `Alt-Svc` header and serve HTTP/2 over TCP only.

Fedora firewall (firewalld) for the host-published NGINX ports:

```sh
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --permanent --add-port=443/udp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

- Only NGINX publishes host ports. `web` and `worker` have no host port.
- Port `4321` must never be public; `docker compose port web 4321` should be
  empty.
- `/api/health` is denied by NGINX for external clients; the web healthcheck is
  internal.
- HTTP/3 needs UDP 443.
- If `www.` is also served, add it to `TRUSTED_HOSTS`, `server_name` and the
  certificate.

For a host-installed NGINX alternative, edit the config to use
`set $jobportal_web 127.0.0.1:4321;`, delete the `resolver` line, install NGINX
on Fedora, and enable `httpd_can_network_connect`.

## 3. VAPID keys

```sh
npm run push:keys
```

Copy the three output lines into `.env`, then restart both web and worker.

- These are not API keys and do not require a vendor account.
- The public key is served by `/api/push/public-key`; the private key stays
  server-side.
- Rotating keys invalidates every existing subscription. Announce it and let
  users re-enable notifications.
- A missing key makes the public-key endpoint return `503`; the feed still
  works.

## 4. Browser lane

- **Local/discovery:** `BROWSER_BACKEND=browse`; requires the OpenCode Browse
  CLI and a real Chromium session.
- **Server:** `BROWSER_BACKEND=playwright`; uses `playwright-core` plus the
  image's `/usr/bin/chromium`. It has one persistent profile under
  `/data/browser-profile` and one page at a time.
- Only public/authorized pages. Never use a browser to bypass a login, captcha,
  robots disallow or ban.
- Smoke-check the backend:

```sh
npm run browser:check -- https://example.com
```

A source opts in with `fetchMode: 'browser'`. HTTP sources continue to work if
the browser backend is unavailable; only browser sources fail.

## 5. Sources

Add one source at a time:

1. Verify robots/ToS and the endpoint in `docs/SOURCES.md`.
2. Add a registry entry with `enabled: false`, `tier` and `fetchMode`.
3. Add a trimmed fixture and offline adapter test.
4. Run `npm run sources:check -- <id>` and inspect the sample.
5. Run `npm run ingest -- <id>` twice; the second run must report `inserted 0`,
   `updated 0`.
6. Enable it and update `docs/SOURCE-MATRIX.md`.

## 6. Health and failures

```sh
docker compose exec web node --import tsx scripts/healthcheck.ts --json
```

The endpoint returns `503` when the database is unusable or an enabled source
has at least three consecutive failures. `blockedSources` reports the classified
block type (`http_403`, `http_429`, `cloudflare`, `akamai`, `captcha`,
`network`, `zero_parse`, `parse`, `unknown`); `zeroParseSources` names sources
whose last failure was an unexpected empty parse.

Check the worker:

```sh
docker compose logs -f worker
# or
journalctl -u jobportal-worker -f
```

A worker restart is safe: sources are leased through `next_run_at`, and ingest is
idempotent by `(source_id, external_id)` and canonical URL.

## 7. Incident checklist

1. Stop the worker if a source is misbehaving:
   `docker compose stop worker` or `systemctl stop jobportal-worker`.
2. Read `/api/health` and the last `ingest_runs` rows. Do not delete job rows;
   disable the source or fix the adapter.
3. If a source is blocked, disable it. Do not add proxies, stealth plugins or
   retry loops.
4. If the web process is down, start it; the DB is WAL and survives process
   restarts.
5. If a bad deploy is suspected, rebuild the previous image/revision, run
   migrations (they are append-only), and restart.
6. For a takedown, disable the source and remove the affected rows only through
   an explicit, reviewed operation; never hard-delete jobs automatically.

Backups are intentionally out of scope for this pass; they are a separate M7
follow-up.
