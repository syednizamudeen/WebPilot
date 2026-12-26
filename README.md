# WebPilot SG

A self-hosted, AI-assisted prospecting and website-audit system for Singapore SMEs.
It finds websites that could be improved, audits them safely, explains the results with a
**local** AI, produces evidence-based proposals, and manages **human-approved** email
outreach — then tracks everything in the [Twenty](https://twenty.com) CRM.

> **Who is this for?** A solo operator offering website health checks, redesigns and
> monthly maintenance. Non-technical users: start with the [User Guide](docs/user-guide.md).
> Technical users: read on.

## What it does

| Step | What happens | Safety built in |
|---|---|---|
| 1. Import leads | Upload a CSV of businesses; duplicates are merged | Records where every contact came from |
| 2. Audit websites | Playwright + Lighthouse check speed, mobile, accessibility, SEO; desktop/mobile screenshots | Isolated browser with SSRF protection; respects robots.txt; never bypasses logins/CAPTCHAs |
| 3. AI analysis | Local Ollama model explains the findings in plain English | Sees only structured findings, ignores page instructions, cannot invent issues or set prices |
| 4. Proposal PDF | Findings + AI explanation + a care package | Prices and scope always come from config, never AI |
| 5. Outreach | Drafts a personalised email | **Nothing sends without explicit human approval**; suppression, 30-day repeat, daily limit and live-sending checks run twice |
| 6. Replies | Records replies; STOP/unsubscribe handled automatically | Opt-outs are rule-based and final; AI only suggests labels |
| CRM | Summary status synced to Twenty | Detailed evidence stays in WebPilot's own database |

## Architecture

```
          You (dashboard http://localhost:4000)        Twenty CRM (http://localhost:3000)
                         │                                         ▲
                         ▼                                         │ REST API (summary only)
              ┌─────────────────────┐   BullMQ jobs   ┌────────────┴────────┐
              │ backend (Express 5) │ ──────────────▶ │ worker               │
              │ API + dashboard     │   (Redis)       │ audit / AI / email / │
              └─────────┬───────────┘                 │ CRM sync             │
                        │ Prisma                      └──┬──────────┬────────┘
                        ▼                                │          │
               WebPilot PostgreSQL          private net  ▼          ▼
                                          browser-worker       Ollama (local AI)
                                          Playwright+Lighthouse       │
                                                                SMTP: Mailpit (test)
                                                                or real provider (prod)
```

Details: [docs/architecture.md](docs/architecture.md) · Security design: [docs/security.md](docs/security.md)

## Documentation

| Document | For | Contents |
|---|---|---|
| [docs/user-guide.md](docs/user-guide.md) | Everyone (non-technical) | Daily workflow in the dashboard |
| [docs/compliance.md](docs/compliance.md) | Everyone | Spam Control Act / PDPA / DNC checklist (not legal advice) |
| [twenty/NOTES.md](twenty/NOTES.md) | Everyone | One-time Twenty CRM setup and daily use |
| [docs/operations.md](docs/operations.md) | Technical | Commands, configuration, backups, updates, troubleshooting |
| [docs/security.md](docs/security.md) | Technical | Browser isolation and SSRF protection |
| [docs/architecture.md](docs/architecture.md) | Developers | Services, API contract, queues, data model |
| [docs/TODO.md](docs/TODO.md) | Everyone | Planned features and open decisions |

---

## Local installation (Mac)

Tested on an Apple Silicon Mac (M3, 24 GB RAM) with Docker Desktop. 16 GB RAM works if you
stop Twenty or Ollama when not in use.

### What you need

| Tool | Why | Install |
|---|---|---|
| Docker Desktop | Runs the databases, app and Twenty | https://www.docker.com/products/docker-desktop/ — give it **at least 6–8 GB memory** (Settings → Resources) |
| Homebrew | Installs Ollama | https://brew.sh |
| Git | Gets the code | `xcode-select --install` |
| Node.js 24+ | Only for running tests / developing | `brew install node` |
| ~20 GB free disk | Docker images (~6 GB) + AI model (~5 GB) | — |

Check: `docker --version`, `docker compose version`, `brew --version`.

### Step 1 — Get the code

```bash
git clone <your-repository-url> WebPilotSG
cd WebPilotSG
```

### Step 2 — Create your private secrets

```bash
./scripts/setup-secrets.sh
./scripts/install-git-hooks.sh
```

- Creates `.env` (WebPilot) and `twenty/.env` (Twenty) with strong random secrets,
  readable only by you. They are git-ignored and never printed.
- The hook blocks any commit that would publish a secret.
- **Back up both files in your password manager.**

### Step 3 — Install the local AI (Ollama)

```bash
brew install ollama
brew services start ollama          # runs in the background, starts at login
ollama pull qwen3.5:4b              # ~4 GB download; must match OLLAMA_MODEL in .env
curl -s localhost:11434/api/version # should print a version
```

### Step 4 — Start everything (WebPilot + Twenty CRM)

```bash
docker compose up -d --build        # first run downloads ~5–6 GB and takes a few minutes
docker compose ps                   # all 10 services "Up"; twentycrm-server is "healthy" after 1–2 minutes
curl -s localhost:4000/health       # {"status":"ok","checks":{"database":"up","redis":"up"}}
```

Open **http://localhost:4000** and sign in with the dashboard password:

```bash
grep OPERATOR_PASSWORD .env
```

### Step 5 — Connect Twenty CRM

Twenty is already running from Step 4. Follow [twenty/NOTES.md §1](twenty/NOTES.md) (about 10 minutes):

1. Open http://localhost:3000 and create your administrator account.
2. In Twenty: **Settings → Developers → API keys → Create API key** (role: **Admin**).
3. Add it to `.env`: `TWENTY_API_KEY=<your key>`.
4. Create the WebPilot fields and pipeline:
   ```bash
   cd backend && npm ci && node --env-file=../.env scripts/twenty-setup.js && cd ..
   ```
5. Apply the key to the running app: `docker compose up -d`.

WebPilot works without Twenty — CRM sync is simply skipped until the key is set.

### Step 6 — Try it

1. **Businesses → Import CSV** → upload `docs/samples/sample-leads.csv` (fictional businesses).
2. **Businesses → Add a business** with a site you are allowed to audit, for example the
   practice site `https://quotes.toscrape.com`. Fill in a contact email ending in `.test`,
   a source, and a permissibility note.
3. Open it → **Run audit** → wait ~1 minute → read scores, findings and screenshots.
   The AI interpretation appears ~30 seconds later.
4. **Create proposal** → **Download PDF**.
5. **Draft outreach email** → **Emails to approve** → review → **Approve and send**.
6. Open **http://localhost:8025** (Mailpit): the email is there. Nothing left your Mac.
7. **Replies → Record a reply by hand** with the text `STOP` → the contact moves to the
   **Do-not-email list** automatically.

### Step 7 — Run the automated tests (optional)

```bash
cd backend && npm ci && npm run db:generate && npm test          # 197 tests
cd ../browser-worker && npm ci && npm test                       # 172 tests
```

### Stopping and starting

```bash
docker compose stop                 # stop everything (data kept)
docker compose up -d                # start everything
docker compose stop twentycrm-server twentycrm-worker   # stop only Twenty, to save ~2 GB of memory
```

Never use `docker compose down -v` — it deletes all data. More in [docs/operations.md](docs/operations.md).

---

## Production installation (Linux server)

Run this only after the business process is validated locally and you have reviewed
[docs/compliance.md](docs/compliance.md). Production differs from local in four ways:
HTTPS in front of the app, a real email provider, Ollama in a container, and only the
unsubscribe/webhook paths exposed publicly.

### Server requirements

- Ubuntu 24.04 LTS (or similar) with **16 GB RAM** recommended (8 GB possible with a 4B
  model and Twenty on the same host is tight), 4 vCPU, 60 GB disk.
- A domain, e.g. `webpilot.example.com` (app) and `crm.example.com` (Twenty), with DNS A records to the server.
- An email provider that allows your use case (SMTP credentials), with SPF, DKIM and DMARC
  set up for your sending domain.
- Provider pricing varies — check it against the ~S$50/month budget before choosing a server size.

### Step 1 — Prepare the server

```bash
sudo apt update && sudo apt -y upgrade
# Docker Engine + Compose plugin (official instructions: https://docs.docker.com/engine/install/ubuntu/)
sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
sudo adduser --disabled-password webpilot && sudo usermod -aG docker webpilot
```

Only SSH, HTTP and HTTPS are open. All application ports bind to `127.0.0.1`.

> Docker can bypass ufw for **published** ports. Every port in this project is published on
> `127.0.0.1` only, so nothing is exposed — keep it that way when editing compose files.

### Step 2 — Code and secrets

```bash
sudo -iu webpilot
git clone <your-repository-url> WebPilotSG && cd WebPilotSG
./scripts/setup-secrets.sh
```

Edit `.env` (`nano .env`) and set:

```ini
NODE_ENV=production
APP_BASE_URL=https://webpilot.example.com     # used in unsubscribe links — must be public HTTPS
TRUST_PROXY=1                                 # behind Caddy
TWENTY_PUBLIC_URL=https://crm.example.com     # for the CRM links in WebPilot

DOCKER_SMTP_HOST=smtp.your-provider.example   # real provider (containers use these)
DOCKER_SMTP_PORT=587
SMTP_SECURE=false                             # true only for port 465
SMTP_USER=...
SMTP_PASS=...
MAIL_FROM_NAME="Your Business Name"
MAIL_FROM_ADDRESS=hello@your-domain.sg
MAIL_SENDER_IDENTITY="Your Business Name (UEN ...), Singapore"

OUTREACH_LIVE_SENDING=false                   # turn on in Step 7, not before
OUTREACH_DAILY_SEND_LIMIT=10
```

In `twenty/.env` set `SERVER_URL=https://crm.example.com`.

Copy both files into your password manager.

### Step 3 — Start everything in production mode

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -s localhost:4000/health
```

`docker-compose.prod.yml` sets `NODE_ENV=production` (secure cookies), runs **Ollama as a
container** on the private network, and does not start Mailpit. Twenty is included, as it is locally.

Tip: `alias dcp='docker compose -f docker-compose.yml -f docker-compose.prod.yml'`.

### Step 4 — Download the AI model and time it

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec ollama ollama pull qwen3.5:4b
```

Without a GPU the model is slower than on a Mac. Run one audit and check that the AI analysis
finishes within `OLLAMA_TIMEOUT_MS` (2 minutes by default) before going live.

### Step 5 — HTTPS reverse proxy (Caddy)

Install Caddy (https://caddyserver.com/docs/install), then put this in `/etc/caddy/Caddyfile`.
It gets HTTPS certificates automatically and exposes **only** what recipients need; the
dashboard and CRM are limited to your own IP address (or use a VPN such as Tailscale and
remove the public site blocks for them entirely).

```caddyfile
webpilot.example.com {
	# Public: unsubscribe links and the inbound-reply webhook
	@public path /unsubscribe/* /webhooks/inbound-email
	handle @public {
		reverse_proxy 127.0.0.1:4000
	}
	# Operator only: dashboard and API
	@operator remote_ip 203.0.113.10/32   # <- your office/home IP
	handle @operator {
		reverse_proxy 127.0.0.1:4000
	}
	respond 403
}

crm.example.com {
	@operator remote_ip 203.0.113.10/32
	handle @operator {
		reverse_proxy 127.0.0.1:3000
	}
	respond 403
}
```

```bash
sudo systemctl reload caddy
```

Check: `https://webpilot.example.com/unsubscribe/x` shows an "invalid link" page from
anywhere; the dashboard opens only from your IP.

### Step 6 — Connect Twenty

Same as local Step 5 (create admin at `https://crm.example.com`, create API key, add
`TWENTY_API_KEY` to `.env`), then:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
  webpilot-backend node scripts/twenty-setup.js
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

### Step 7 — Switch on live sending (deliberately)

1. Work through the checklist in [docs/compliance.md](docs/compliance.md); get qualified
   advice if unsure.
2. Send yourself a test: create a business with **your own** address, approve, check delivery,
   the footer and that the unsubscribe link works over HTTPS.
3. Set `OUTREACH_LIVE_SENDING=true` in `.env`, then `dcp up -d`. The dashboard banner turns
   **red ("Live sending")**.

### Step 8 — Backups, updates and monitoring

- **Backups:** schedule the commands in [docs/operations.md §4](docs/operations.md) with cron
  (prefix `docker compose` with the two `-f` files), copy dumps **off the server** (encrypted),
  and **test a restore**.
- **Updates:** `sudo apt upgrade` monthly; `git pull && dcp up -d --build` for WebPilot;
  Twenty per [twenty/NOTES.md §5](twenty/NOTES.md). Back up first.
- **Monitoring:** watch `https://webpilot.example.com/health` from your own IP (or locally with
  `curl localhost:4000/health` in a cron job) and `dcp logs --tail=100 webpilot-backend webpilot-worker`.
- **Retention:** delete prospects you no longer need (see the PDPA notes in compliance.md).

### Running "production" on your Mac instead

If a server is out of budget, you can keep running everything on your Mac and expose only
`/unsubscribe/*` and `/webhooks/inbound-email` through a tunnel (for example Cloudflare
Tunnel with path rules). Set `APP_BASE_URL` to the tunnel's HTTPS address and `TRUST_PROXY=1`.
Your Mac must then be on whenever recipients might click an unsubscribe link.

---

## Project layout

```
WebPilotSG/
├── README.md                  ← you are here
├── docker-compose.yml         WebPilot + Twenty, started together
├── docker-compose.prod.yml    production overrides
├── .env.example               settings template (no real values)
├── scripts/                   setup-secrets, check-secrets (pre-commit), install-git-hooks
├── backend/                   Express API, jobs, Prisma schema, dashboard (public/), tests
├── browser-worker/            isolated Playwright + Lighthouse audit service
├── twenty/                    Twenty's official compose file, our overrides, NOTES.md
├── docs/                      guides, compliance, security, architecture, sample CSV
└── storage/                   screenshots, reports, PDFs (git-ignored)
```

## Keeping secrets out of git

This repository is designed to be public:

- Real values live only in `.env` and `twenty/.env` (git-ignored, `chmod 600`).
- `storage/`, `backups/`, logs and database dumps are git-ignored (they hold prospect data).
- `./scripts/install-git-hooks.sh` enables a pre-commit check that refuses to commit secret
  files, any secret value from your `.env` files, or private-key/token patterns.
  Run it by hand any time: `./scripts/check-secrets.sh`.

## Status and limitations

- Package prices (S$79/149/249) and allowances in `backend/src/config/packages.js` are
  **unvalidated starting points**; the emergency-work rate is not set.
- Proposal PDFs are not yet attached to Twenty records (summary fields only).
- Inbound replies are recorded by hand or via `POST /webhooks/inbound-email`; no mailbox
  integration is included.
- Not legal advice: the compliance features support, but do not replace, your own judgement
  and qualified advice.
