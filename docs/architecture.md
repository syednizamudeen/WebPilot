# WebPilot SG — Architecture & Build Contract

This document is the contract between the parts of WebPilot SG. Each part is owned by
one module; modules talk to each other only through the interfaces below.

## 1. Services and ports

| Service | Where it runs | Address (from your Mac) | Address (inside Docker) |
|---|---|---|---|
| Twenty CRM (`twentycrm-server`, `-worker`, `-postgres`, `-redis`) — see [twenty/NOTES.md](../twenty/NOTES.md) | root compose, included from `twenty/webpilot.override.yml` | http://localhost:3000 | http://twentycrm-server:3000 |
| WebPilot API (`webpilot-backend`) | root `docker-compose.yml` or `npm run dev` | http://localhost:4000 | http://webpilot-backend:4000 |
| WebPilot worker (`webpilot-worker`) | root compose or `npm run worker:dev` | — | — |
| WebPilot PostgreSQL | root compose | 127.0.0.1:5433 | webpilot-postgres:5432 |
| WebPilot Redis | root compose | 127.0.0.1:6380 | webpilot-redis:6379 |
| Browser worker (`webpilot-browser-worker`) | root compose, **never published** | — | http://webpilot-browser-worker:4100 |
| Mailpit (fake inbox) | root compose | http://localhost:8025 (UI), SMTP 1025 | mailpit:1025 |
| Ollama | **native macOS** | http://localhost:11434 | http://host.docker.internal:11434 |

All published ports bind to `127.0.0.1`. The browser worker sits only on the `audit`
network, so it cannot reach Postgres, Redis, Mailpit or Twenty.

**Naming:** our services and containers start with `webpilot-`, Twenty's with `twentycrm-`. Shared
third-party tools keep their own service name (`mailpit`, `ollama`). Docker networks: `internal`
(WebPilot's data), `audit` (untrusted browser), `twentycrm` (the CRM). `twenty/twenty.compose.yml` is
Twenty's official file; `twenty/webpilot.override.yml` gives its services our names and settings.

## 2. Secrets

* Real values live only in `.env` (root) and `twenty/.env`. Both are git-ignored and `chmod 600`.
* `.env.example` holds placeholders only. `scripts/setup-secrets.sh` creates `.env`.
* `scripts/check-secrets.sh` runs as a pre-commit hook and blocks commits containing secrets.
* Code reads settings only through `backend/src/config/index.js` (`config.X`).

## 3. Backend layout and ownership

```
backend/src/
  config/index.js            foundation     validated env → `config`
  config/packages.js         Phase 6        package codes, prices, scope (never AI-set)
  lib/prisma.js              foundation     `prisma`
  lib/logger.js              foundation     `logger` (pino, redacts secrets)
  lib/queues.js              foundation     `QUEUES`, `enqueue(name, data, opts)`, `redisPing()`
  lib/activity.js            foundation     `logActivity({actor, action, entityType, entityId, details})`, `actorFor(req)`
  lib/storage.js             foundation     `writeStorageFile(area, name, data)` → relative path; `resolveStoragePath(rel)`
  lib/status.js              foundation     `advanceStatus(businessId, target)` (forward-only)
  lib/http-errors.js         foundation     `HttpError`, `badRequest`, `notFound`, `conflict`, `unprocessable`
  middleware/auth.js         foundation     `requireAuth` (Bearer API key OR session + CSRF)
  middleware/validate.js     foundation     `validate(zodSchema, part)` → `req.valid[part]`
  routes/health.js, auth.js  foundation
  routes/dashboard.js        Phase 3
  routes/activity.js                        activity log (reads through services/activity.js)
  routes/businesses.js       Phase 3/4
  routes/audits.js           Phase 5
  routes/proposals.js        Phase 6
  routes/outreach.js, replies.js, suppression.js, public.js   Phase 7
  services/twenty/           Phase 1/2      Twenty API client
  services/discovery/        Phase 4        CSV import, de-duplication
  services/audit/            Phase 5        browser-worker client, result persistence
  services/report/           Phase 6        client health report: fixed grading rules and wording (no AI)
  services/ollama/           Phase 6        Ollama JSON client
  services/proposals/        Phase 6        analysis prompt, proposal builder, PDF
  services/email/, services/outreach/       Phase 7
  jobs/twenty-sync.js        Phase 4
  jobs/audit.js              Phase 5
  jobs/analysis.js           Phase 6
  jobs/email-send.js, jobs/reply-classify.js  Phase 7
  workers/index.js           foundation     runs every job module
backend/public/              Dashboard UI (static, vanilla JS)
browser-worker/              Phase 5
twenty/                      Phase 1/2
```

Job module shape: `export const concurrency = N; export default async function process(job)`.

## 4. Authentication

* API clients: `Authorization: Bearer <WEBPILOT_API_KEY>`.
* Dashboard: `POST /auth/login {password}` → `{authenticated, csrfToken}` and a signed
  `webpilot_session` cookie (httpOnly, SameSite=Strict). `GET /auth/me`, `POST /auth/logout`.
  Every non-GET `/api` request from the dashboard must send `X-CSRF-Token`.
* Errors always look like `{ "error": { "message": "...", "details"?: [...] } }`.

## 5. Queues (`lib/queues.js`)

| Queue | Job data | Producer | Consumer |
|---|---|---|---|
| `twenty-sync` | `{ businessId }` | anyone, after changing a business | Phase 4 |
| `audit` | `{ auditId }` | `POST /api/audits` | Phase 5 |
| `analysis` | `{ auditId }` | audit job on success | Phase 6 |
| `email-send` | `{ outreachMessageId }` (jobId `send-<id>`; BullMQ forbids `:` in ids) | approve endpoint | Phase 7 |
| `reply-classify` | `{ replyId }` | reply endpoints | Phase 7 |

Producers call `enqueue(QUEUES.X, data)`. Twenty sync is skipped (and logged) when
`TWENTY_API_KEY` is empty, so the app works without the CRM connected.

## 6. Cross-module interfaces

### 6.1 Twenty client — `services/twenty/client.js` (Phase 1/2)

```js
export function createTwentyClient({ apiUrl, apiKey, fetchImpl = fetch, timeoutMs = 15000 })
export const twentyClient // built from config
// client API:
client.isConfigured           // boolean
await client.upsertCompany({
  twentyCompanyId?, name, domain?, websiteUrl?, industry?, leadSource?,
  webpilotStatus?,            // one of LeadStatus values
  auditStatus?, auditScore?, proposalStatus?, proposalPackage?,
  lastContactedAt?, nextFollowUpAt?, customerStatus?, doNotContact?,
  webpilotBusinessId,
}) // → { id }
await client.upsertPerson({ twentyPersonId?, companyId, name?, email?, phone? }) // → { id }
```
Throws `TwentyError` (with `status`) on failure. Retries 429/5xx with backoff.

### 6.2 Ollama client — `services/ollama/client.js` (Phase 6)

```js
export class OllamaError extends Error {}
export async function isAvailable() // → boolean
export async function generateJson({ system, prompt, schema /* zod */, model?, timeoutMs? })
// → parsed, schema-validated object. Throws OllamaError on timeout / invalid output.
```

### 6.3 Browser worker HTTP API (Phase 5)

`POST /audit` with `Authorization: Bearer <BROWSER_WORKER_TOKEN>`, body `{ "url": "https://..." }`
→ `200 { finalUrl, technical, findings: [{category, code, severity, title, evidence, recommendation, source}],
scores: {performance, accessibility, seo, bestPractices}, lighthouseReport, screenshots: {desktop, mobile} }`
(screenshots base64 PNG). `422 { error }` when the URL is refused by SSRF rules. `GET /health`.

## 7. REST API

All under `/api`, authenticated. List endpoints return `{ items, total, page, pageSize }`
and accept `page` (default 1) and `pageSize` (default 25, max 100).

**Dashboard (Phase 3)**
* `GET /api/dashboard` → `{ counts: { businesses, byStatus: {STATUS: n}, audits: {QUEUED, RUNNING, COMPLETED, FAILED}, proposalsReady, outreachPendingApproval, repliesUnreviewed, suppressed }, recentActivity: ActivityLog[8] }`
* `GET /api/activity?who=you|ai|system|api&topic=businesses|audits|proposals|emails|signins` → paged activity log; each entry adds `who` and `business {id,name}`

**Businesses (Phase 3/4)**
* `GET /api/businesses?status=&q=` — list (q matches name/domain)
* `POST /api/businesses` — create one → `201`. Fields: `name` (required), `websiteUrl`, `industry`, `contactName`, `contactEmail`, `phone`, `sourceName`, `sourceUrl`, `collectedAt`, `notes`, `permissibilityNote`. `409` if the domain already exists.
* `GET /api/businesses/:id` → business + `audits` (latest 5) + `proposals` + `outreachMessages`
* `PATCH /api/businesses/:id` — edit fields, `status`, `permissibilityNote`
* `POST /api/businesses/import` — multipart field `file` (CSV, ≤1 MB) **or** JSON `{ csv: "..." }`
  → `{ batchId, totalRows, created, updated, needsReview, failed, errors: [{row, message}] }`
* `POST /api/businesses/:id/sync` → `202` (enqueue Twenty sync)

CSV header (case-insensitive, extra columns ignored):
`business_name, website_url, industry, contact_name, business_email, phone, source_name, source_url, date_collected, notes`

**Audits (Phase 5)**
* `POST /api/audits { businessId, url? }` → `202 { audit }`; if that business already has a QUEUED/RUNNING audit, `200` with it
* `GET /api/audits?businessId=&status=`
* `GET /api/audits/:id` → audit + `findings` + `business {id,name,domain}` + `report` (client health report: grade, answers, first fixes; `null` until completed)
* `GET /api/audits/:id/screenshots/:kind` (`desktop`|`mobile`) → PNG
* `GET /api/audits/:id/lighthouse` → Lighthouse JSON
* `POST /api/audits/:id/analyze` → `202` re-run AI analysis

**Proposals (Phase 6)**
* `GET /api/proposals/packages` → `[{ code, name, monthlyPriceCents, currency, scope }]`
* `POST /api/proposals { auditId, packageCode? }` → `201 proposal` (PDF generated)
* `GET /api/proposals?businessId=&status=`, `GET /api/proposals/:id`
* `GET /api/proposals/:id/pdf` → PDF
* `POST /api/proposals/:id/regenerate` → `200 proposal`

**Outreach (Phase 7)**
* `POST /api/outreach { proposalId, recipientEmail?, recipientName?, subject?, bodyText? }` → `201` draft (`PENDING_APPROVAL`); `409` if that proposal+recipient already exists
* `GET /api/outreach?status=`, `GET /api/outreach/:id`
* `GET /api/outreach/:id/preview` → `{ to, from, subject, text, html }` exactly as it will be sent (with footer). `html` is built from the same text by `services/email/template.js`
* `PATCH /api/outreach/:id` — edit recipient/subject/body while `PENDING_APPROVAL`
* `POST /api/outreach/:id/approve { confirm: true }` → `202` queued, or `422 { error, details: [reasons] }` when pre-send checks block it (also accepts BLOCKED messages after they are fixed)
* `POST /api/outreach/:id/reject`

**Replies & suppression (Phase 7)**
* `POST /api/replies { fromEmail, subject?, bodyText, inReplyTo? }` — record a reply by hand → `201`
* `GET /api/replies?unreviewed=true`, `POST /api/replies/:id/review { classification }`
* `GET /api/suppression`, `POST /api/suppression { email? | domain?, reason }`, `DELETE /api/suppression/:id`

**Settings (read-only, no secrets)**
* `GET /api/settings` → `{ realEmailSending, localTestInbox, dailySendLimit, twentyConnected, crmUrl, ollamaModel }` (`crmUrl` is `null` in production until `TWENTY_PUBLIC_URL` is set)

**Public (Phase 7, no auth)**
* `GET /unsubscribe/:token` (confirm page) and `POST /unsubscribe/:token` (suppress)
* `POST /webhooks/inbound-email` with header `X-Webhook-Token: <INBOUND_WEBHOOK_TOKEN>`

## 8. Status flow

`advanceStatus()` only moves a business forward along:
DISCOVERED → NEEDS_REVIEW → QUALIFIED → AUDIT_PENDING → AUDITED → PROPOSAL_READY →
APPROVED_FOR_OUTREACH → CONTACTED → INTERESTED → NEGOTIATING → CUSTOMER.
`LOST`, `DO_NOT_CONTACT` and `CUSTOMER` are never changed automatically, except that an
opt-out always sets `DO_NOT_CONTACT`.

## 9. Testing

* `cd backend && npm test` (Vitest). Tests use the dev Postgres/Redis (`docker compose up -d webpilot-postgres webpilot-redis mailpit`).
* Tests in `backend/test/<area>/`. Each test cleans up the rows it creates.
* External services (Twenty, Ollama, browser worker) are mocked in unit tests.
