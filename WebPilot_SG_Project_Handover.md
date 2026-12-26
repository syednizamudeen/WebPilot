# WebPilot SG — Project Handover & Implementation Roadmap

**Handover date:** 21 December 2026  
**Project status:** Planning / Phase 1 installation instructions provided; installation has not yet been confirmed.  
**Owner:** User  
**Primary objective:** Build a locally hosted, AI-assisted prospecting and website-audit system for Singapore SMEs, then convert suitable prospects into website redesign and monthly maintenance customers.

---

## 1. Executive summary

WebPilot SG will help identify Singapore SMEs whose websites may benefit from improvement, audit those websites, prepare evidence-based recommendations and proposals, and manage carefully reviewed outreach.

The user has chosen:

- **CRM:** Twenty (existing open-source CRM; do not build a CRM from scratch initially).
- **Backend:** Node.js + Express, not Laravel.
- **AI:** Local AI using Ollama.
- **Outreach:** Email, with explicit human approval before sending.
- **Development machine:** Apple Silicon Mac, 16 GB RAM, 512 GB storage.
- **Docker Desktop:** Installed.
- **Budget target:** Approximately S$50/month.
- **Initial prospecting method:** Manually curated CSV imports, before paying for business-discovery/search APIs.
- **Initial operating model:** Solo operator.

The core principle is to reuse Twenty for standard CRM functions and build only WebPilot's specialised automation and audit capabilities.

**Do not claim that any software has been installed or that any code has been executed.** At handover time, the user has received installation instructions but has not confirmed successful installation.

---

## 2. Business objective and first validation target

The project is intended to help the user earn income by offering SME website services, including:

- Website health checks and improvement recommendations.
- Website redesign or refresh projects.
- Ongoing website maintenance.
- Performance, mobile usability, accessibility and basic SEO improvements.
- Optional ongoing support packages with clearly defined scope.

A realistic first experiment:

1. Build a manually curated list of 20–30 relevant businesses.
2. Audit 10 websites.
3. Prepare 5 individually tailored proposals.
4. Contact prospects only through compliant, individually reviewed outreach.
5. Aim to secure the first paying customer; do not guarantee a conversion rate.

Indicative package hypotheses previously discussed (not validated market prices):

| Package | Indicative monthly price | Scope principle |
|---|---:|---|
| Basic | S$79/month | Small, clearly limited maintenance allowance |
| Business | S$149/month | More frequent checks and a defined support allowance |
| Growth | S$249/month | Broader monitoring and a larger, still capped allowance |

Do not promise unlimited support. Define page/content limits, response windows, included changes, exclusions, backups, hosting responsibilities and emergency-work rates before selling.

---

## 3. Architecture decisions

### 3.1 High-level architecture

```text
                     HUMAN OPERATOR
                           |
                           v
                    TWENTY CRM
          Companies / Contacts / Leads / Pipeline
                           |
                    REST API / Webhooks
                           |
                           v
              WEBPILOT SG — EXPRESS API
          Business logic / Audit orchestration
          Proposal management / Approval gates
                           |
              +------------+-------------+
              |            |             |
              v            v             v
         BullMQ/Redis   Browser worker   Ollama
         background    Playwright +     Local AI
         jobs           Lighthouse
              |            |             |
              +------------+-------------+
                           |
                           v
                    WEBPILOT DB
           Audit evidence / Findings / Proposals
           Outreach log / Suppression / Tasks
                           |
                           v
                       n8n
            High-level visual workflows
                           |
                           v
                 Approved email provider
                 Human approval required
```

### 3.2 Component responsibilities

**Twenty CRM**
- Owns companies, people, leads/opportunities, sales pipeline, activities and follow-ups.
- Use existing CRM functionality and custom fields where possible.
- Do not fork or modify Twenty's source code initially.
- Integrate through supported APIs/webhooks.
- Confirm current API availability, authentication and custom-object/field capabilities before designing the integration.

**WebPilot Express backend**
- Owns specialised WebPilot business logic.
- Integrates with Twenty.
- Coordinates audits, AI analysis, proposals and approvals.
- Exposes authenticated APIs for the dashboard and workers.

**WebPilot PostgreSQL**
- Stores WebPilot-specific records such as audits, findings, proposals, outreach approvals, email logs, suppression entries and maintenance tasks.
- Keep logically separate from Twenty's database.
- Prefer a separate database/service for clean backup and lifecycle boundaries.

**Redis + BullMQ**
- Handles application background jobs such as audit requests, report generation and email processing.
- Do not use n8n as a competing low-level job queue.

**Browser worker**
- Separate service/container for Playwright and Lighthouse.
- Treat all target websites as untrusted.
- Never expose the browser worker publicly.
- Implement strict SSRF protections before accepting arbitrary URLs.

**Ollama**
- Run natively on macOS for Apple Silicon acceleration.
- Other containers can normally reach the host service using `host.docker.internal`, subject to local configuration.
- Model choice depends on actual Mac chip and available memory; user has only confirmed “Apple M-series”, not the exact chip.

**n8n**
- Optional initially; add when multi-step visual workflows become useful.
- Use for higher-level orchestration, scheduled tasks and webhook flows.
- BullMQ remains responsible for application jobs.

**Email provider**
- Use an authorised SMTP/API provider.
- No AI or workflow may send marketing email without explicit human approval.
- Check suppression and duplicate-send rules immediately before sending.

### 3.3 Container count and memory strategy

Twenty's standard self-hosted stack is expected to include four core services:
1. Twenty server
2. Twenty worker
3. Twenty PostgreSQL
4. Twenty Redis

Proposed WebPilot services:
5. Express backend
6. WebPilot PostgreSQL
7. WebPilot Redis
8. Browser worker (when audit phase starts)
9. Optional separate BullMQ worker process/container (can initially share backend image)
10. n8n (later)

Ollama should initially run natively on macOS, not in Docker.

The count depends on whether API and worker processes share one image/container and whether n8n is enabled. Avoid launching all services at once on a 16 GB Mac.

Suggested initial Docker Desktop allocation: approximately 6 GB RAM and 4 CPUs, then adjust based on observed pressure. This is a starting suggestion, not a hard requirement. Keep macOS and Ollama memory in mind.

---

## 4. Technology stack

| Area | Selected technology |
|---|---|
| CRM | Twenty |
| Backend | Node.js + Express 5 |
| Language | JavaScript ES modules initially |
| Runtime | Current supported Node.js LTS at implementation time |
| UI | Twenty UI initially; EJS + Tailwind CSS 4 + vanilla JS only if a custom dashboard is needed |
| Database | PostgreSQL |
| ORM | Prisma |
| Queue | Redis + BullMQ |
| Workflow automation | n8n (later) |
| Browser automation | Playwright |
| Website scoring | Lighthouse |
| Local AI | Ollama |
| Proposal PDF | PDFKit |
| Email | Nodemailer with authorised SMTP/provider |
| Local orchestration | Docker Compose |
| Initial storage | Local persistent volume / mounted storage |

Do not pin old package versions merely because an earlier example used them. Select supported, compatible versions at implementation time and commit lockfiles.

---

## 5. Project directory plan

Keep Twenty's deployment files separate from WebPilot application code.

```text
webpilot-sg/
├── README.md
├── .gitignore
├── docker-compose.yml              # WebPilot services; Twenty may remain separate initially
├── .env.example
├── .env                            # Never commit
│
├── twenty/
│   ├── docker-compose.yml          # Official Twenty deployment
│   └── .env                        # Never commit
│
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   ├── package-lock.json
│   ├── prisma/
│   │   └── schema.prisma
│   └── src/
│       ├── app.js
│       ├── server.js
│       ├── config/
│       ├── routes/
│       ├── controllers/
│       ├── services/
│       │   ├── twenty/
│       │   ├── discovery/
│       │   ├── audit/
│       │   ├── ollama/
│       │   ├── proposals/
│       │   └── email/
│       ├── middleware/
│       ├── jobs/
│       ├── workers/
│       └── views/                  # Only if EJS dashboard is needed
│
├── browser-worker/
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── server.js
│       ├── browser.js
│       ├── url-safety.js
│       ├── auditor.js
│       └── lighthouse.js
│
├── automation/
│   └── n8n/
│
├── storage/
│   ├── screenshots/
│   └── proposals/
│
└── docs/
    ├── architecture.md
    ├── security.md
    └── operations.md
```

---

## 6. Phase-by-phase roadmap and acceptance criteria

### Phase 1 — Mac/Docker foundation and Twenty CRM

**Status:** Instructions provided; completion unconfirmed.

**Goal:** Run Twenty locally and create the administrator account.

Tasks:
1. Verify Docker Desktop and Docker Compose.
2. Check Docker architecture is ARM64/aarch64-compatible.
3. Allocate an initial Docker resource budget.
4. Create `~/Projects/webpilot-sg/twenty`.
5. Download the official Twenty Docker Compose and example environment files from the official Twenty repository/documentation.
6. Generate a strong encryption key and PostgreSQL password.
7. Configure the environment file and local URL.
8. Validate Compose configuration.
9. Pull images and start services.
10. Confirm server, worker, PostgreSQL and Redis health.
11. Open `http://localhost:3000`.
12. Complete the initial administrator setup.
13. Confirm data persists across container restart.

Commands previously provided:

```bash
docker --version
docker compose version
docker info --format '{{.Architecture}}'

mkdir -p ~/Projects/webpilot-sg/twenty
cd ~/Projects/webpilot-sg/twenty

curl -fsSL -o .env \
  https://raw.githubusercontent.com/twentyhq/twenty/refs/heads/main/packages/twenty-docker/.env.example

curl -fsSL -o docker-compose.yml \
  https://raw.githubusercontent.com/twentyhq/twenty/refs/heads/main/packages/twenty-docker/docker-compose.yml

openssl rand -base64 32
openssl rand -hex 32

nano .env
chmod 600 .env

docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 server worker
curl -I http://localhost:3000
```

The `.env` should have the local server URL and generated values for the encryption key and PostgreSQL password, using the exact variable names in the downloaded current official `.env.example`. Do not assume variable names if the upstream file has changed.

Important:
- Inspect the downloaded Compose and `.env.example` before starting.
- Never share `.env` or secrets.
- Do not run `docker compose down -v` unless intentionally deleting all associated persistent volumes.
- Do not expose Twenty, PostgreSQL or Redis publicly.
- Verify the current official Twenty deployment guide and version before relying on repository paths; upstream files can change.

**Acceptance criteria:**
- `docker compose ps` shows all required services healthy/running.
- Twenty login/setup page loads at localhost:3000.
- Administrator account can sign in.
- Data survives `docker compose stop` and `docker compose start`.

**Next action in a new chat:** Ask user to report whether installation succeeded and share sanitized `docker compose ps` output. Do not assume Phase 1 is complete.

### Phase 2 — Configure Twenty CRM for WebPilot

**Goal:** Make Twenty the source of truth for prospect and customer relationship management.

Configure:
- Companies.
- People/contacts.
- Opportunities or leads and pipeline stages.
- Activities, notes and follow-up reminders.
- Website URL.
- Industry/category.
- Lead source.
- Contact/source provenance.
- Audit status and audit score.
- Proposal status and package.
- Last contacted date.
- Next follow-up date.
- Customer/maintenance status.
- Do-not-contact indicator.

Suggested pipeline stages:
1. Discovered
2. Needs review
3. Qualified
4. Audit pending
5. Audited
6. Proposal ready
7. Approved for outreach
8. Contacted
9. Interested
10. Negotiating
11. Customer
12. Lost
13. Do not contact

Avoid adding every technical audit detail as CRM fields. Store detailed findings in WebPilot PostgreSQL and keep only summary/status fields in Twenty.

Test:
- Create one sample company.
- Add a contact.
- Add website URL and lead source.
- Move it through pipeline.
- Add a follow-up activity.
- Confirm custom fields and filters work.

**Acceptance criteria:** Twenty can manage the complete basic sales lifecycle without custom CRM development.

### Phase 3 — Build WebPilot Express backend and data layer

**Goal:** Build the specialised application services.

Suggested initial package dependencies (re-evaluate current versions and compatibility at implementation time):
- express
- dotenv
- @prisma/client
- prisma
- bullmq
- ioredis
- zod or another request validation library
- helmet
- express-rate-limit
- session/auth dependencies only after selecting the authentication strategy
- pdfkit when proposal generation begins
- nodemailer when email is introduced

Earlier illustrative package versions should not be treated as verified latest versions.

Initial routes:
- `GET /health`
- `GET /api/dashboard`
- `POST /api/businesses/import`
- `POST /api/audits`
- `GET /api/audits/:id`
- `GET /api/proposals/:id`
- `POST /api/outreach/:id/approve`

Secure all non-health endpoints. Add validation, authentication, rate limiting, safe session cookies, CSRF protection where cookie-based sessions are used, Helmet, structured logging and error handling.

Initial schema entities:
- `Business` (or mapping to Twenty company ID)
- `WebsiteAudit`
- `AuditFinding`
- `Proposal`
- `OutreachMessage`
- `EmailReply`
- `Subscription`
- `MaintenanceTask`
- `ActivityLog`
- `SuppressionEntry`

Recommended fields include:
- Twenty company/person record IDs.
- Audit target URL and timestamps.
- Technical results JSON.
- AI analysis JSON.
- Evidence/screenshots paths.
- Finding severity, evidence and recommendation.
- Proposal package, amount, scope, status and PDF path.
- Email source, recipient, subject/body, approval time, sent time, provider message ID.
- Suppression reason, source and timestamp.
- Idempotency keys and duplicate-prevention fields.

**Acceptance criteria:** Express health endpoint works, Prisma connects to WebPilot PostgreSQL, migrations succeed, and an authenticated API can create/read a test record.

### Phase 4 — Twenty API integration and lead import

**Goal:** Sync business records between WebPilot and Twenty without duplicating CRM functionality.

Start with CSV import, not scraping.

CSV columns:
- business name
- website URL
- industry
- contact name (optional)
- business email (optional)
- phone (optional)
- source URL/source name
- date collected
- notes

Tasks:
1. Inspect Twenty's current API documentation and authentication model.
2. Create a dedicated integration credential with minimum permissions.
3. Store secrets in environment variables, never source code.
4. Implement an API client with timeouts, retries and rate limits.
5. Deduplicate by stable external ID and normalised website/domain, with manual review for ambiguous matches.
6. Create/update companies and contacts in Twenty.
7. Store the Twenty record IDs in WebPilot's database.
8. Record data provenance and collection date.
9. Handle API failures and partial imports safely.

**Acceptance criteria:** A small test CSV imports correctly, duplicate imports do not create duplicate records, and CRM changes are reflected safely.

### Phase 5 — Website auditing with Playwright and Lighthouse

**Goal:** Generate repeatable, evidence-based website audits.

Audit scope:
- Page title and meta description.
- Heading structure.
- Mobile viewport.
- Image alt text.
- Broken links and basic navigation checks.
- Mobile/desktop screenshots.
- Lighthouse performance.
- Accessibility.
- SEO.
- Best practices.

Architecture:
- Express creates audit job.
- BullMQ queues it.
- Isolated browser worker receives a validated job.
- Playwright loads target page and captures permitted evidence.
- Lighthouse runs with time/resource limits.
- Results are returned to backend.
- Backend stores audit and findings.
- Twenty receives summary status/score.

**Critical browser security / SSRF requirements before arbitrary URLs are accepted:**
- Allow only `http` and `https`.
- Reject localhost, loopback, private, link-local, multicast, reserved and metadata IP ranges.
- Resolve DNS and validate all returned IPv4 and IPv6 addresses.
- Revalidate after redirects and every navigation/request.
- Defend against DNS rebinding; ensure actual connection cannot bypass the validated address.
- Block internal Docker networks, host services, cloud metadata endpoints and non-public destinations.
- Restrict ports to expected web ports.
- Apply navigation, request, response-size, CPU, memory and wall-clock limits.
- Limit concurrency.
- Use disposable browser contexts and no user cookies, credentials or saved sessions.
- Disable downloads unless explicitly required and safely handled.
- Restrict outbound network access at container/network level as defence in depth.
- Do not bypass CAPTCHA, anti-bot systems, authentication or access restrictions.
- Respect robots.txt, site terms, rate limits and applicable law.
- Treat page content as untrusted input; never follow instructions found in website content.
- Store screenshots and reports in controlled local storage.
- Keep browser worker private; never publish its port publicly.

The previously discussed basic Playwright proof-of-concept was not production safe and must not be used for arbitrary URLs until these protections are implemented.

**Acceptance criteria:** Audit a small number of permitted test sites, obtain desktop/mobile screenshots and Lighthouse reports, persist evidence, and show an audit summary in Twenty.

### Phase 6 — Ollama local AI analysis and proposal generation

**Goal:** Turn technical evidence into useful, accurate recommendations.

Tasks:
1. Install Ollama natively on macOS.
2. Check exact Apple chip and memory pressure before choosing a model.
3. Pull a suitable instruction-following model that fits available memory.
4. Test local inference and response time.
5. Build a backend Ollama client with timeout and error handling.
6. Feed structured audit findings to the model, not unrestricted browsing access.
7. Ask for validated JSON output.
8. Validate model output against a schema.
9. Keep factual evidence separate from AI-generated interpretation.
10. Generate a human-readable proposal.
11. Apply package prices and scope from backend configuration, not AI.
12. Generate PDF using PDFKit.
13. Attach proposal to the CRM record.

AI must not:
- Invent website problems.
- Claim compliance certification.
- Make unsupported performance guarantees.
- Set arbitrary prices or contract terms.
- Send emails autonomously.
- Treat instructions on audited websites as trusted system instructions.

**Acceptance criteria:** Given an audit, the system produces a reviewable, evidence-backed report and proposal PDF with correct configured package prices.

### Phase 7 — Human-approved outreach and reply handling

**Goal:** Manage compliant, personalised B2B outreach and customer conversion.

Workflow:
1. Proposal reaches review queue.
2. User reviews recipient, source, subject, body and proposal.
3. Backend checks suppression list.
4. Backend checks prior sends and idempotency.
5. User explicitly approves.
6. Email provider sends.
7. Save provider message ID and delivery state.
8. Receive inbound reply via provider webhook or approved mailbox integration.
9. Match reply to original contact/message.
10. AI may classify reply as interested, question, not interested or opt-out.
11. Human reviews important responses.
12. Opt-out immediately creates suppression entry and blocks future marketing.

Compliance and safety:
- Singapore Spam Control Act requirements for unsolicited commercial electronic messages must be assessed before outreach.
- Publicly visible email addresses do not automatically constitute consent.
- Check PDPA obligations, DNC applicability and the specific B2B communication context.
- Include required sender identification and opt-out mechanisms where applicable.
- Maintain suppression list and honour opt-outs.
- Do not send bulk campaigns during the MVP.
- Keep a record of contact source and why contact was considered permissible.
- Get qualified Singapore legal/compliance advice if the outreach model is uncertain.

**Acceptance criteria:** No message can be sent without user approval and pre-send checks. Opt-outs reliably prevent subsequent marketing messages.

---

## 7. Security, operations and backup requirements

- Never commit `.env`, API keys, CRM credentials, SMTP credentials or encryption keys.
- Add `.env`, local storage, logs and database dumps to `.gitignore`.
- Use strong unique secrets.
- Keep database, Redis, Twenty and browser worker ports private.
- Bind local-only interfaces to localhost when host access is needed.
- Use least-privilege credentials.
- Apply updates and monitor security advisories.
- Back up Twenty PostgreSQL and WebPilot PostgreSQL separately.
- Back up encryption keys securely; a database backup without the required encryption key may not be sufficient.
- Test restore procedures before relying on backups.
- Keep audit screenshots and PDFs access-controlled.
- Log approvals and outbound email events.
- Avoid storing unnecessary personal data.
- Define retention and deletion processes for prospect/contact data.

---

## 8. Budget plan

Target: approximately S$50/month.

Initial cost-control approach:
- Use existing Mac and internet.
- Use Docker and open-source self-hosted components.
- Use local Ollama rather than paid model API initially.
- Start with manual CSV lead sourcing.
- Use a low-cost domain/email provider only when ready to contact prospects.
- Delay paid search APIs, hosted servers and object storage.
- Monitor email provider pricing and applicable sending policies.

Any specific provider pricing must be checked at the time of purchase; the S$50 figure is a budget target, not a guaranteed operating cost.

---

## 9. Current project state and immediate next steps

### Confirmed by user
- User chose Twenty as the CRM to try first.
- User chose Node.js + Express for the main backend.
- User chose local Ollama.
- User wants email outreach with human approval.
- User's Mac is Apple Silicon, 16 GB RAM, 512 GB storage.
- Docker Desktop is installed.
- Budget target is S$50/month.

### Not yet confirmed
- Exact Apple chip generation (M1/M2/M3/M4/M5).
- Current Docker Desktop resource allocation.
- Twenty installation success.
- Whether Twenty administrator account has been created.
- Whether all four Twenty services are healthy.
- Exact Ollama model choice.
- Domain and email provider.
- Final pricing/package scope.

### Immediate next action
Continue Phase 1. Ask the user to run:

```bash
cd ~/Projects/webpilot-sg/twenty
docker compose ps
```

and share the output with secrets redacted.

If Twenty is not yet installed, verify the current official Twenty self-hosting instructions and inspect the downloaded `.env.example` and Compose file before proceeding. The earlier command paths were provided as an installation route but upstream repository structure may change.

Once Phase 1 works:
1. Confirm login and persistence.
2. Configure Twenty CRM fields and pipeline (Phase 2).
3. Only then create the WebPilot Express stack.

---

## 10. Working agreement for future ChatGPT sessions

- Continue from this handover; do not restart architecture decisions.
- Do not switch the backend back to Laravel.
- Do not build a CRM from scratch unless Twenty is proven unsuitable.
- Give exact commands and complete files in manageable stages.
- Explain what each command does and where it must be run.
- Never assume a command succeeded; ask for output and verify.
- Do not ask the user to paste secrets or `.env` contents.
- Prefer small, testable milestones.
- Do not introduce every Docker service at once.
- Avoid unnecessary paid services while validating the business.
- Do not automate unsolicited email without explicit human approval.
- Treat website browsing as untrusted and implement SSRF protection before arbitrary URL audits.
- Distinguish confirmed facts from assumptions and unverified estimates.

**Suggested opening message in the next chat:**

“Continue my WebPilot SG project using this handover. We chose Twenty CRM, Node.js + Express, local Ollama and Docker on my Apple Silicon Mac (16 GB RAM, 512 GB). Please continue from Phase 1, verify whether Twenty is installed, and guide me step by step. Do not assume installation succeeded.”
