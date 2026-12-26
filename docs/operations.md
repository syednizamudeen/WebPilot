# WebPilot SG — Operations Guide (technical)

For whoever installs, runs, backs up and troubleshoots WebPilot SG. For installation see
the [README](../README.md); for the design contract see [architecture.md](architecture.md).

Run all commands from the project root (`WebPilotSG/`) unless a section says otherwise.

---

## 1. What runs where

| Component | Started by | Address |
|---|---|---|
| WebPilot API + dashboard (`webpilot-backend`) | root `docker compose` | http://localhost:4000 |
| Background jobs (`webpilot-worker`) | root `docker compose` | — |
| Browser worker (`webpilot-browser-worker`: Playwright + Lighthouse) | root `docker compose` | private, never published |
| WebPilot PostgreSQL / Redis | root `docker compose` | 127.0.0.1:5433 / 127.0.0.1:6380 |
| Mailpit (test inbox) | root `docker compose` | http://localhost:8025 |
| Twenty CRM (`twentycrm-server`, `-worker`, `-postgres`, `-redis`) | root `docker compose` (includes `twenty/webpilot.override.yml`) | http://localhost:3000 |
| Ollama (local AI) | Homebrew service on macOS | http://localhost:11434 |

Approximate memory: Twenty ~2 GB, browser worker up to 2 GB during an audit, Ollama
~4–5 GB while a model is loaded (it unloads after a few idle minutes), everything else < 1 GB.

## 2. Everyday commands

| Task | Command |
|---|---|
| Start everything | `docker compose up -d` |
| Status | `docker compose ps` |
| Logs (API / jobs) | `docker compose logs -f --tail=100 webpilot-backend webpilot-worker` |
| Logs (Twenty) | `docker compose logs -f --tail=100 twentycrm-server twentycrm-worker` |
| Logs (audits) | `docker compose logs -f --tail=100 webpilot-browser-worker` |
| Stop everything (data kept) | `docker compose stop` |
| Stop only Twenty (saves ~2 GB) | `docker compose stop twentycrm-server twentycrm-worker` |
| Rebuild after code changes | `docker compose up -d --build` |
| Apply `.env` changes | `docker compose up -d` (recreates containers whose settings changed) |
| Health | `curl -s localhost:4000/health` → `{"status":"ok",...}` |
| Ollama status | `brew services list \| grep ollama` and `ollama ps` |

> **Never run `docker compose down -v`** (in either folder). `-v` deletes the database
> volumes — all prospects, audits, proposals and CRM data are lost permanently.

## 3. Configuration reference (`.env`)

`.env` is created by `./scripts/setup-secrets.sh` and is never committed. After editing it,
run `docker compose up -d`.

| Setting | Default | Meaning |
|---|---|---|
| `WEBPILOT_API_KEY` | generated | Bearer token for API clients/scripts |
| `OPERATOR_PASSWORD` | generated | Dashboard password |
| `SESSION_SECRET`, `UNSUBSCRIBE_SECRET`, `INBOUND_WEBHOOK_TOKEN`, `BROWSER_WORKER_TOKEN` | generated | Internal secrets. Changing `UNSUBSCRIBE_SECRET` invalidates unsubscribe links already sent — don't. |
| `POSTGRES_PASSWORD` / `DATABASE_URL` | generated | WebPilot database. Change only on a fresh install. |
| `APP_BASE_URL` | `http://localhost:4000` | Used to build unsubscribe links. Must be the public HTTPS URL in production. |
| `TRUST_PROXY` | `0` | Set `1` behind one HTTPS reverse proxy (production). |
| `TWENTY_API_KEY` | empty | Twenty API key. Empty = CRM sync is skipped. |
| `TWENTY_PUBLIC_URL` | empty | Address you open Twenty at, used for the **Open CRM** and **View in CRM** links. Empty = `http://localhost:3000`; in production the links stay hidden until it is set. |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Must be pulled with `ollama pull <model>` first. |
| `OLLAMA_TIMEOUT_MS` | `120000` | AI request timeout. |
| `SMTP_*`, `DOCKER_SMTP_HOST/PORT` | Mailpit | Email server. Docker containers use `DOCKER_SMTP_*` (default `mailpit:1025`). |
| `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS`, `MAIL_SENDER_IDENTITY` | placeholders | Shown in every email. Set real values before live sending. |
| `OUTREACH_LIVE_SENDING` | `false` | Safety switch: while false, email can only go to a local SMTP server. |
| `OUTREACH_DAILY_SEND_LIMIT` | `10` | Max outreach emails per day (Singapore time, sent + queued). `0` = no limit. |

Package prices and scope are in `backend/src/config/packages.js` (rebuild after changing).

## 4. Backups and restore

Back up **both** databases, the stored evidence files, and the secret files. Do it before
every update and on a schedule.

```bash
mkdir -p backups
# WebPilot database
docker compose exec -T webpilot-postgres pg_dump -U webpilot -d webpilot -Fc > backups/webpilot-$(date +%F).dump
# Twenty database
docker compose exec -T twentycrm-postgres pg_dump -U postgres -d default -Fc > backups/twenty-$(date +%F).dump
# Screenshots, Lighthouse reports and proposal PDFs
tar -czf backups/storage-$(date +%F).tar.gz storage
```

`backups/` is git-ignored. Dumps contain personal data: keep them on an encrypted disk.
Store **copies of `.env` and `twenty/.env` in a password manager** — without Twenty's
`ENCRYPTION_KEY` a Twenty backup cannot be fully restored.

**Restore** (WebPilot example — test this before you rely on it):

```bash
docker compose stop webpilot-backend webpilot-worker
docker compose exec -T webpilot-postgres pg_restore -U webpilot -d webpilot --clean --if-exists < backups/webpilot-YYYY-MM-DD.dump
tar -xzf backups/storage-YYYY-MM-DD.tar.gz
docker compose start webpilot-backend webpilot-worker
```

Twenty: same pattern with `docker compose exec -T twentycrm-postgres pg_restore -U postgres -d default --clean --if-exists`, stopping `twentycrm-server twentycrm-worker` first.

## 5. Updating

- **WebPilot code:** back up, pull the new code, `docker compose up -d --build`. Database
  migrations run automatically when the backend starts (`prisma migrate deploy`).
- **Twenty:** see [twenty/NOTES.md](../twenty/NOTES.md) §5 (change `TAG=` in `twenty/.env`).
- **Ollama:** `brew upgrade ollama && brew services restart ollama`.
- **Dependencies:** `cd backend && npm outdated`; update deliberately, run tests, commit the lockfile.

## 6. Changing the AI model

```bash
ollama pull <new-model>         # download the new model
# set OLLAMA_MODEL=<new-model> in .env
docker compose up -d            # apply
ollama rm <old-model>           # optional: free disk space
```

The default is `qwen3.5:4b` (≈23 s per analysis on an Apple M3, ~4.2 GB RAM while loaded).
`qwen2.5:7b` also works (≈25 s, ~4.8 GB) but wrote less specific explanations in testing.

## 7. Running the tests

```bash
docker compose up -d webpilot-postgres webpilot-redis mailpit
cd backend
npm ci                 # first time only
npm run db:generate    # first time / after schema changes
npm test               # 197 tests
cd ../browser-worker
npm ci && npm test     # 172 tests (no network needed)
```

Backend tests use their own database (`webpilot_test`, created automatically) and their own Redis
space, so they never touch your businesses, activity log or job queue. External services
(Twenty, Ollama, the browser worker) are mocked; the email tests deliver to Mailpit.

## 8. Developing on your Mac without Docker for the backend

```bash
docker compose up -d webpilot-postgres webpilot-redis mailpit webpilot-browser-worker
cd backend
npm run dev            # API on :4000 with auto-reload
npm run worker:dev     # jobs
```

Limitation: the browser worker is deliberately not published to your Mac, so **audits only
run when `webpilot-worker` runs inside Docker**. Everything else works natively.

## 9. Database changes

Edit `backend/prisma/schema.prisma`, then:

```bash
cd backend
npx prisma migrate dev --name describe_change   # creates + applies a migration
npm run db:generate
```

Commit the new folder under `prisma/migrations/`.

## 10. Security checklist

- `.env`, `twenty/.env` are `chmod 600` and git-ignored; the pre-commit hook
  (`scripts/check-secrets.sh`, enabled by `scripts/install-git-hooks.sh`) blocks commits
  that contain them or any of their secret values.
- All ports bind to `127.0.0.1`. The browser worker is on its own network and cannot
  reach the databases. Details: [security.md](security.md).
- Rotate a secret by changing it in `.env` and running `docker compose up -d`
  (except `POSTGRES_PASSWORD` and `UNSUBSCRIBE_SECRET` — see §3).
- Rotate the Twenty API key in Twenty → Settings → Developers if it is exposed.
- Review [compliance.md](compliance.md) before switching on live sending.

## 11. Troubleshooting

| Symptom | Check | Fix |
|---|---|---|
| `/health` says `degraded` | `docker compose ps` | Start the database/Redis: `docker compose up -d` |
| Backend exits at start with "Invalid environment configuration" | Message lists the bad keys (never values) | Fix `.env`; run `./scripts/setup-secrets.sh` on a new machine |
| Audit stuck in QUEUED | `docker compose logs webpilot-worker` | Start the worker: `docker compose up -d webpilot-worker` |
| Audit FAILED "Browser worker is unreachable" | Running the worker natively? | Audits need the Docker `webpilot-worker` (§8) |
| Audit FAILED with robots.txt / 403 / not public | Expected | The site refused automated access or the URL is not public |
| No AI analysis, `aiError` set | `curl localhost:11434/api/version`, `ollama list` | `brew services start ollama`; `ollama pull <OLLAMA_MODEL>` |
| Twenty sync skipped | Worker log says `TWENTY_API_KEY not set` | Add the key to `.env`, `docker compose up -d` |
| Twenty sync errors | `twentySyncError` on the business; worker log | Re-run `node --env-file=../.env scripts/twenty-setup.js` in `backend/`; check the key has the Admin role |
| Email BLOCKED | Reasons on the email page | Fix the reason (note, suppression, daily limit…) and approve again |
| Email stuck in SENDING | Worker crashed mid-send | Check the provider/Mailpit for whether it went out; deliberately not retried to avoid double sends |
| Commit refused by check-secrets | The message names the key/file | Remove the secret from the staged file; never commit `.env` |
| Mac slow | Docker Desktop memory | Stop Twenty when not needed; Ollama unloads models when idle |
