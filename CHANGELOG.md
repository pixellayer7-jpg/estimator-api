# Changelog

## 2.13.0

- Privacy: public `GET /api/v1/quotes/:id` omits internal CRM `notes`
- A valid Bearer token (admin, crm, or readonly) still receives `notes`, with `Cache-Control: private, no-store`
- Missing or invalid tokens get the public view, including in local open mode; CRM lists and exports are unchanged
- OpenAPI + README updated; `@fastify/rate-limit` 11.3.1 and `globals` 17.15.1

## 2.12.0

- Audit: `GET /api/v1/audit` accepts optional `resourceId` (quote, lead, or backup id); invalid values return 400
- Responses echo `resourceId`; SQLite and Postgres list queries apply the same filter
- OpenAPI + README updated

## 2.11.0

- Production: `NODE_ENV=production` requires `LIST_QUOTES_TOKEN` or `API_TOKENS`; process exits if neither is set
- CORS: unset `CORS_ORIGIN` in production defaults to `https://pixellayer7-jpg.github.io` (Pages origin, no path)
- Render blueprint: generated admin token, Pages URLs, ephemeral `/tmp/estimator-data` on the free plan (no persistent disk)
- Toolchain: Fastify 5.12.10, `@fastify/cors` 11.4.3, and related npm minor/patch updates

## 2.10.0

- Lists + export: optional `projectType` and inclusive UTC `from`/`to` (YYYY-MM-DD on `createdAt`) for quotes and leads
- Invalid type/range → 400; responses echo `projectType` / `from` / `to`
- OpenAPI + README updated; SQLite and Postgres drivers share the same filters

## 2.9.0

- Notify: optional email/webhook on `lead.created`, `quote.patch`, and `lead.patch`
- Channels: `NOTIFY_WEBHOOK_URL` (Formspree / generic JSON POST) or `RESEND_API_KEY` + `NOTIFY_TO` (Resend)
- Failures never block CRM responses; `/health` includes `notifyConfigured`
- OpenAPI health note + env docs

## 2.8.0

- Stats series: `GET /api/v1/stats/series?grain=day|week&days=` — UTC day / ISO-week created-at buckets for quotes and leads (public; zeros filled)
- OpenAPI + catalog entry; dual SQLite/Postgres store helpers
- Docs: interview talk track for `node:sqlite` default vs `DATABASE_URL` Postgres (README + curl walkthrough)

## 2.7.0

- Export: `GET /api/v1/export/quotes` and `/api/v1/export/leads` download JSON or CSV (`format`, optional `status` / `q`)
- Auth: list permission (readonly OK); attachment headers + `X-Export-Count`; capped at 5000 rows
- OpenAPI Export tag; rate limit 10/min

## 2.6.0

- Quotes/leads: optional `notes` field (max 4000 chars); list/get include `notes`
- `PATCH` accepts `status` and/or `notes` (`minProperties: 1`); empty string clears to `null`
- Schema migration adds `notes` on existing SQLite/Postgres tables; audit records note edits

## 2.5.0

- Audit: successful `PATCH` quote/lead and SQLite `GET /api/v1/backup` write `audit_events` (role + detail)
- `GET /api/v1/audit` lists events (`limit` / `offset` / optional `action`); admin-only when tokens configured
- Dual driver: SQLite + Postgres schema; OpenAPI Audit tag; `/me` includes `audit` permission

## 2.4.0

- Lists: `GET /api/v1/quotes` and `GET /api/v1/leads` support `q` search (quotes: quoteRef/id; leads: name/email/quoteRef)
- Response includes `q`; quote list items now include `quoteRef`
- OpenAPI + unit/store/e2e cover the search path (SQLite + Postgres drivers)

## 2.3.0

- Auth: multi-token roles via `API_TOKENS` (`admin` / `crm` / `readonly`); `LIST_QUOTES_TOKEN` remains admin
- Permissions: list (all roles), write/PATCH (admin+crm), backup (admin only) — wrong role → **403**
- `GET /api/v1/me` reports `{ auth, role, permissions }` (open mode when no tokens configured)
- OpenAPI + unit/integration tests cover role gates

## 2.2.0

- Lists: `GET /api/v1/quotes` and `GET /api/v1/leads` support `offset` + `status` filter; response adds `total`, `limit`, `offset`, `status`
- Invalid `status` → 400; SQLite and Postgres drivers both paginate/filter
- OpenAPI + e2e cover the filtered list path

## 2.1.0

- E2E: Playwright API suite (`npm run test:e2e`) starts a real server and walks quote → lead → PATCH → stats → Bearer backup
- CI: runs `test:e2e` after coverage (request-only, `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`)
- Docs: README / LOCAL-DEV mention the CRM HTTP flow

## 2.0.0

- Storage: optional **PostgreSQL** via `DATABASE_URL` (default remains SQLite under `DATA_DIR`)
- Dual driver: same public HTTP API; `/health` includes `storageDriver: sqlite|postgres`
- Migrate: `npm run migrate` applies idempotent schema for the active driver
- Compose: `docker compose --profile postgres up` runs Postgres + `api-pg` on port 3001
- Backup: `GET /api/v1/backup` returns **501** when Postgres is configured (use provider/`pg_dump`)
- Dep: `pg` for the Postgres pool

## 1.4.0

- Backup: `GET /api/v1/backup` downloads a consistent SQLite snapshot (`VACUUM INTO` after WAL checkpoint); always requires `LIST_QUOTES_TOKEN` (503 if unset)
- CLI: `npm run backup` writes the same snapshot into `DATA_DIR`
- OpenAPI: Backup tag + binary response; catalog `endpoints.backup`

## 1.3.0

- Storage: quotes and leads now live in **SQLite** (`DATA_DIR/estimator.sqlite`) via Node’s built-in `node:sqlite` (WAL, zero native deps — Alpine/Docker friendly)
- One-time migration: existing `quotes.json` / `leads.json` are imported on first open, then renamed to `*.migrated`
- Public HTTP API unchanged (same routes, schemas, and camelCase JSON)
- Docker / compose: same `DATA_DIR` volume now holds the SQLite file (and optional leftover `*.migrated` JSON)
- Coverage gates: lines 100% / branches 82% / functions 100% (branch floor adjusted for SQLite defensive paths)

## 1.2.3

- Tests: health 503 when storage fails, corrupt quote store → 500, invalid lead/quote ids and quoteRef, non-finite min/max, lead GET by id and limit parsing
- Store: corrupt JSON, unknown status buckets, missing update ids, and max-capacity trim for quotes and leads
- Coverage gates raised to lines 100% / branches 86% / functions 98% (was 95 / 65 / 96)

## 1.2.2

- Security: Fastify 5.12.7 (was 5.12.5). 5.12.2–5.12.5 could skip header schema checks when a client sent a different letter case of a constrained header name ([GHSA-389g-gv7q-r4x8](https://github.com/advisories/GHSA-389g-gv7q-r4x8))
- Security: `ip-address` 10.7.4, pulled in by the rate limiter. 10.7.3 and earlier could stall the process on one long IPv6 zone string ([GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5))
- `npm audit` for production dependencies is clean again

## 1.2.1

- Tooling: Prettier (same config as the frontends) and ESLint 10 flat config; `npm run check` = format + lint + test (code was already lint-clean)
- Coverage: `npm run test:coverage` with gates at lines 95% / branches 65% / functions 96%; CI posts the table to the job summary
- `engines` is now `>=22.13` (coverage gate flags need Node 22.8+)

## 1.2.0

- Deps: `@fastify/cors` 11 and `@fastify/rate-limit` 11 (`npm audit` clean)
- CORS: explicit `methods` (GET/HEAD/POST/PATCH) because cors 11 defaults to GET/HEAD/POST, which would block CRM status PATCH preflights; covered by a new test
- Runtime: Node 22 (`engines`, `.nvmrc`, CI, Docker `node:22-alpine`)

## 1.1.3

- Docs: committed static OpenAPI at [`docs/openapi.json`](./docs/openapi.json) (open on GitHub without starting the API)
- Scripts: `npm run docs:openapi` regenerates from the same `buildOpenApiDocument` as `GET /api/v1/openapi.json`

## 1.1.2

- OpenAPI: richer `/api/v1/openapi.json` with request examples, response samples, Bearer security scheme, tags, and servers
- Interview-friendly schemas for QuoteCreate / LeadCreate / status PATCH

## 1.1.1

- Docs: README endpoint table now covers leads, PATCH status, stats, OpenAPI, and share `links`
- Docs: 5-minute curl walkthrough (`docs/CURL-WALKTHROUGH.md`) + `npm run demo:curl`
- `POST /api/v1/quotes` response includes `links.calculator` and `links.contact` share URLs
- Configure via `FRONTEND_CALCULATOR_URL` and `FRONTEND_LANDING_URL`

## 1.1.0

- Lead lifecycle: default `status: new`, PATCH `/api/v1/leads/:id`, GET `/api/v1/leads/:id`
- `/api/v1/stats` returns `quotesByStatus` and `leadsByStatus` breakdowns
- `docker-compose.yml` sets `LIST_QUOTES_TOKEN=dev-token` for local CRM

## 1.0.0

- `POST /api/v1/leads` — store contact form submissions (landing + calculator)
- `GET /api/v1/leads` — list recent leads (optional Bearer, same token as quotes)
- `PATCH /api/v1/quotes/:id` — update quote status (`draft` | `sent` | `accepted` | `declined`)
- `GET /api/v1/stats` — includes `totalLeads`
- Quotes created with default `status: draft`

## 0.7.1
