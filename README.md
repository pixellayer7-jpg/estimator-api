# estimator-api

> **Portfolio highlight** · [My GitHub](https://github.com/pixellayer7-jpg) · Pairs with [project-estimator](https://github.com/pixellayer7-jpg/project-estimator)  
> Node 22 · Fastify 5 · JSON Schema · CORS · Bearer-protected list · Node test runner (~100% line coverage) · ESLint + Prettier · CI

Minimal **Node.js + Fastify** service for **PixelLayer** to **save** calculator payloads, **leads**, and **CRM status** — shareable `?load=<uuid>` links plus an optional online CRM.

**Live frontends:** [Landing](https://pixellayer7-jpg.github.io/1/) · [Quote calculator](https://pixellayer7-jpg.github.io/project-estimator/) · [CRM admin](https://pixellayer7-jpg.github.io/project-estimator/?admin=1) (wire with `VITE_QUOTE_API_URL` / `VITE_LEAD_API_URL` + CORS when deployed).

## What it does (v2.13.0)

| Method  | Path                    | Auth                | Description                                                                                                                                                                  |
| ------- | ----------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/`                     | —                   | Service name, version, and endpoint map (JSON)                                                                                                                               |
| `GET`   | `/health`               | —                   | Liveness + storage writable check; includes `version`                                                                                                                        |
| `GET`   | `/api/v1/openapi.json`  | —                   | OpenAPI 3.0.3 with schemas, request/response examples, Bearer security (static copy: [`docs/openapi.json`](./docs/openapi.json))                                             |
| `GET`   | `/api/v1/me`            | Bearer if token set | Current `{ auth, role, permissions }` (`auth=open` when no tokens configured)                                                                                                |
| `GET`   | `/api/v1/stats`         | —                   | `{ totalQuotes, totalLeads, quotesByStatus, leadsByStatus, version }`                                                                                                        |
| `GET`   | `/api/v1/stats/series`  | —                   | Created-at time series (`grain=day\|week`, `days` 1–90); filled `{ bucket, count }` for quotes and leads                                                                     |
| `GET`   | `/api/v1/backup`        | Admin Bearer        | Download SQLite snapshot (`application/vnd.sqlite3`). Needs admin token (503 if none configured). Offline: `npm run backup`                                                  |
| `GET`   | `/api/v1/audit`         | Admin (if tokens)   | Audit log for successful PATCH + backup (`limit` / `offset` / optional `action` / `resourceId`). Open in local/dev when no tokens are set                                    |
| `GET`   | `/api/v1/export/quotes` | list role           | Download all matching quotes as JSON or CSV (`format`, optional `status` / `q` / `projectType` / `from` / `to`). Attachment + `X-Export-Count`; capped at 5000 rows (10/min) |
| `GET`   | `/api/v1/export/leads`  | list role           | Same for leads                                                                                                                                                               |
| `GET`   | `/api/v1/quotes`        | Bearer if token set | List quotes (newest first); `limit` 1–100, `offset`, optional `status` / `q` / `projectType` / `from`/`to` (UTC YYYY-MM-DD). Echoes filters; items omit `summary`            |
| `POST`  | `/api/v1/quotes`        | —                   | Save quote snapshot (JSON Schema). Returns `{ id, createdAt, path, loadQuery, links }` with `links.calculator` / `links.contact`                                             |
| `GET`   | `/api/v1/quotes/:id`    | —                   | Load one saved quote (UUID). Public share link omits `notes`; a valid Bearer token includes them                                                                             |
| `PATCH` | `/api/v1/quotes/:id`    | write role          | Update quote `status` and/or `notes` (max 4000)                                                                                                                              |
| `GET`   | `/api/v1/leads`         | Bearer if token set | List leads (newest first); `limit` / `offset` / optional `status` / `q` / `projectType` / `from`/`to`. Same page shape as quotes                                             |
| `POST`  | `/api/v1/leads`         | —                   | Store contact lead (`name`, `email`, `message` required; optional `subject`, `projectType`, `timeline`, `quoteRef`, `source`, `lang`). Default `status: new`                 |
| `GET`   | `/api/v1/leads/:id`     | Bearer if token set | Load one lead by UUID                                                                                                                                                        |
| `PATCH` | `/api/v1/leads/:id`     | write role          | Update lead `status` and/or `notes` (max 4000)                                                                                                                               |

**Auth note:** Configure **`LIST_QUOTES_TOKEN`** (admin) and/or **`API_TOKENS`** (`admin:…,crm:…,readonly:…` or JSON). Roles: **admin** list+write+backup+audit · **crm** list+write · **readonly** list. Missing/wrong token → **401**; authenticated but insufficient role → **403**. Single-quote `GET /api/v1/quotes/:id` stays public but omits internal `notes` unless the request carries a valid token (a missing or wrong token gets the public view, including in open mode). Leave tokens empty for local/dev open mode. **`NODE_ENV=production` requires at least one token** or the process exits.

**Validation highlights (quotes):** invalid body → **400**; `lang` must be **`en`** or **`zh`** if sent; `min` ≤ `max` (finite); **`quoteRef`** must be a UUID when provided; **`extraSections`** stored as a **string** (0–20); body max **256 KiB** → **413**. New quotes default to `status: draft`.

**Leads:** `source` is `landing` \| `calculator` (default `landing`). Rate limits: quotes POST 30/min, leads POST 20/min (global 100/min).

**Storage (dual driver):**

- **Default:** SQLite under `DATA_DIR` (`estimator.sqlite`, WAL) via Node’s built-in **`node:sqlite`** (`DatabaseSync`) — **no native addon**, Alpine/Docker-friendly. Requires **Node ≥ 22.13** (`engines` / `.nvmrc`). Legacy `quotes.json` / `leads.json` import once → `*.migrated`.
- **Postgres:** set `DATABASE_URL` (e.g. `postgres://user:pass@host:5432/db`). Schema is applied on first connect / `npm run migrate`. Multi-instance safe; `/health` reports `storageDriver: postgres`.
- **Backup:** `GET /api/v1/backup` is SQLite-only (501 on Postgres — use managed backups / `pg_dump`).

**Interview talk track (storage):** Default path is intentional — `node:sqlite` keeps the portfolio demo **zero-ops** (one volume, no sidecar DB). Flip to Postgres with one env var when you need multi-instance or a managed provider; the **HTTP API stays the same**. Say: “SQLite for local/demo and single-node deploy; `DATABASE_URL` when the host already runs Postgres.”

Unknown paths return **`404`** `{ "error": "Not found" }`. Non-UUID `:id` → **400** `{ "error": "Invalid id" }`.

Responses include **`X-Content-Type-Options: nosniff`** and **`X-API-Version`**.

**Security:** see [SECURITY.md](./SECURITY.md). Changelog: [CHANGELOG.md](./CHANGELOG.md).

## Run locally

Use **Node 22** (see **`engines`** in `package.json`; optional **`.nvmrc`** for `nvm use`).

```bash
cd estimator-api
npm install
cp .env.example .env   # optional
npm run dev            # http://localhost:3000
```

**Local CRM compose:** see [docs/LOCAL-DEV.md](./docs/LOCAL-DEV.md) (`docker-compose.yml` sets `LIST_QUOTES_TOKEN=dev-token`).

Example:

```bash
curl -s http://localhost:3000/
curl -s http://localhost:3000/health
curl -s http://localhost:3000/api/v1/stats
curl -s http://localhost:3000/api/v1/openapi.json
# Or open the committed static copy (no server): docs/openapi.json
# Regenerate after OpenAPI changes: npm run docs:openapi
curl -s -X POST http://localhost:3000/api/v1/quotes \
  -H "content-type: application/json" \
  -d '{"projectType":"landing","addOnIds":[],"extraSections":"0","min":800,"max":1200,"lang":"en","summary":"..."}'
curl -s "http://localhost:3000/api/v1/quotes?limit=5" \
  -H "authorization: Bearer $LIST_QUOTES_TOKEN" # if LIST_QUOTES_TOKEN is set
curl -s -X POST http://localhost:3000/api/v1/leads \
  -H "content-type: application/json" \
  -d '{"name":"Ada","email":"ada@example.com","message":"Need a landing page","source":"landing","lang":"en"}'
curl -s -X PATCH http://localhost:3000/api/v1/leads/<uuid> \
  -H "content-type: application/json" \
  -H "authorization: Bearer $LIST_QUOTES_TOKEN" \
  -d '{"status":"contacted"}'
curl -s "http://localhost:3000/api/v1/export/quotes?format=csv" \
  -H "authorization: Bearer $LIST_QUOTES_TOKEN" -o quotes.csv
curl -s "http://localhost:3000/api/v1/export/leads?format=json&q=Ada" \
  -H "authorization: Bearer $LIST_QUOTES_TOKEN" -o leads.json
```

## Environment

| Variable                  | Meaning                                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                    | Listen port (default `3000`)                                                                                                        |
| `HOST`                    | Bind address (default `0.0.0.0`)                                                                                                    |
| `CORS_ORIGIN`             | Comma-separated allowed origins (no path). Empty = allow all in **dev**; production defaults to `https://pixellayer7-jpg.github.io` |
| `DATA_DIR`                | Override directory for `estimator.sqlite` (and legacy JSON import)                                                                  |
| `DATABASE_URL`            | When set, use PostgreSQL instead of SQLite                                                                                          |
| `PG_POOL_MAX`             | Optional Postgres pool size (default `10`)                                                                                          |
| `LIST_QUOTES_TOKEN`       | Legacy admin bearer (list / write / backup)                                                                                         |
| `API_TOKENS`              | Multi-role tokens: `admin:t1,crm:t2,readonly:t3` or JSON array                                                                      |
| `FRONTEND_CALCULATOR_URL` | Base URL for `links.calculator` in POST quote responses                                                                             |
| `FRONTEND_LANDING_URL`    | Base URL for `links.contact` (`?quote=<id>#contact`)                                                                                |
| `NOTIFY_WEBHOOK_URL`      | Optional Formspree / JSON webhook for CRM change emails                                                                             |
| `RESEND_API_KEY`          | Optional Resend API key (used when webhook unset)                                                                                   |
| `NOTIFY_TO`               | Resend recipient (required with `RESEND_API_KEY`)                                                                                   |
| `NOTIFY_FROM`             | Resend from address (default Resend onboarding sender)                                                                              |

**Notify (optional):** On new lead (`POST /leads`) and successful quote/lead `PATCH`, the API can POST a short summary to **Formspree/webhook** or send mail via **Resend**. Unconfigured = no-op (demo-safe). Delivery errors are logged as result objects and **never** fail the CRM request. `/health.notifyConfigured` shows whether a channel is set.

## Deploy (Docker / Render / Railway)

### Docker

```bash
docker build -t pixelayer-estimator-api .
docker run -p 3000:3000 \
  -e CORS_ORIGIN=https://pixellayer7-jpg.github.io \
  -e LIST_QUOTES_TOKEN=change-me \
  -e DATA_DIR=/var/data \
  -v estimator-data:/var/data \
  pixelayer-estimator-api
```

Compose (`docker compose up --build`) mounts volume `estimator-data` → `/var/data` for SQLite.

Postgres profile (API on **:3001**):

```bash
docker compose --profile postgres up --build
# API: http://localhost:3001  DATABASE_URL → service db
```

### Render (one-click blueprint)

Repo includes **`render.yaml`**. On [Render](https://render.com): **New → Blueprint** → connect this repo. The blueprint sets `NODE_ENV=production`, CORS to the GitHub Pages origin, frontend URLs, a generated **`LIST_QUOTES_TOKEN`**, and `DATA_DIR=/tmp/estimator-data`. Free Render services have **no persistent disk** — SQLite resets on restart/sleep. Add a disk or **`DATABASE_URL`** on a paid plan for durability.

### Wire the frontends

After deploy:

1. After the API has a public HTTPS origin, set GitHub Actions **variable or secret** **`VITE_QUOTE_API_URL`** on **project-estimator** (no trailing slash) → re-run Pages deploy → **Save online copy** + `?load=<uuid>`.
2. Set **`VITE_LEAD_API_URL`** the same way on **project-estimator** and **`1`** (Pages falls back to `VITE_QUOTE_API_URL`) for contact → `POST /api/v1/leads`.
3. Until those URLs are set, Pages builds stay zero-secret. CRM `?admin=1` stays on demo data when the API URL is wired but no token is saved (`?live=1` forces live mode).

## Deploy without your own domain

Use **Railway**, **Render**, **Fly.io**, etc.: HTTPS subdomain. Set `CORS_ORIGIN` to the Pages origin (`https://pixellayer7-jpg.github.io`, no path). Production requires `LIST_QUOTES_TOKEN` or `API_TOKENS` so quote/lead lists and status patches are not public; individual quote share links remain public by UUID.

## Tests

```bash
npm test              # node --test
npm run test:coverage # same, with coverage gates (lines 100%, branches 82%, functions 100%)
npm run test:e2e      # Playwright against a real server (quote → lead → PATCH → backup)
npm run lint          # ESLint 10 flat config
npm run format:check  # Prettier
npm run check         # format:check + lint + test
```

CI runs format, lint, `test:coverage`, then `test:e2e`; the coverage table is posted to the job summary, and a drop below the gates fails the build.

## Interview: 5-minute curl walkthrough

With the API running (`LIST_QUOTES_TOKEN=dev-token npm start`):

```bash
npm run demo:curl
```

Manual curls + talking points: **[docs/CURL-WALKTHROUGH.md](./docs/CURL-WALKTHROUGH.md)**. Static OpenAPI (no server): **[docs/openapi.json](./docs/openapi.json)** (`npm run docs:openapi`). Local full stack: **[docs/LOCAL-DEV.md](./docs/LOCAL-DEV.md)**.

GitHub Actions (**`.github/workflows/ci.yml`**) runs on push/PR with **`permissions: contents: read`**, **concurrency**, and **Node 22**.

## Related repos

- [project-estimator](https://github.com/pixellayer7-jpg/project-estimator) — React calculator / CRM / proposal / portal
- [Landing `1`](https://github.com/pixellayer7-jpg/1) — Marketing site + `#walkthrough`
- [rongen-church](https://github.com/pixellayer7-jpg/rongen-church) — Client WordPress theme preview

## License

MIT — see [LICENSE](./LICENSE).
