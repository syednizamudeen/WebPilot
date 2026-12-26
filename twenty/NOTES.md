# Twenty CRM — setup and daily use

Twenty is the CRM (customer relationship manager) for WebPilot SG. It's your address book
and sales pipeline: every business you might work with is a **Company** in Twenty, its
contact person is a **Person**, and you can add notes, tasks and follow-up reminders.

WebPilot sends **summary** information to Twenty: stage, audit score, proposal status,
last-contacted date and so on. The detailed audit findings, screenshots and proposals stay
in WebPilot's own database.

| | |
|---|---|
| Version installed | Twenty **v2.74.0**, pinned with `TAG` in `twenty/.env` |
| Address | http://localhost:3000. Only this Mac can open it, because it's bound to `127.0.0.1` |
| Containers | `twentycrm-server`, `twentycrm-worker`, `twentycrm-postgres` (PostgreSQL 16) and `twentycrm-redis` (Redis 8), started with WebPilot by the main `docker-compose.yml` |
| Data | Docker volumes `twenty_db-data` (database) and `twenty_server-local-data` (uploaded files) |
| Secrets | `twenty/.env`, which is git-ignored and `chmod 600`. Never share or commit it |

---

## 1. What you must do once, by hand (about 10 minutes)

Claude doesn't create accounts or type passwords, so these steps are yours.

### Step 1: Create the administrator account

1. Make sure Twenty is running (see section 2): `docker compose ps`.
   Twenty's four services should be `Up`, and `twentycrm-server` should say `(healthy)`.
2. Open **http://localhost:3000** in your browser.
3. Click **Continue with Email**, enter your email and choose a strong password.
   Store the password in your password manager.
4. Follow the on-screen steps: enter your name and a workspace name, such as "WebPilot SG".
   You can skip inviting teammates.
5. You should now see the Twenty home screen with Companies, People and Opportunities
   in the left menu.

### Step 2: Create an API key so WebPilot can talk to Twenty

1. In Twenty, click **Settings** (bottom-left), then **Developers**, then **API keys**.
   (Older Twenty versions call this page **APIs & Webhooks**.)
2. Click **Create API key**.
   * **Name**: `WebPilot backend`
   * **Expiration**: pick a date you'll remember, for example 1 year. You'll need a new key
     when this one expires.
   * **Role**: **Admin**. The setup script in step 3 creates fields, and that needs the
     *Data model* permission. (If you want a stricter key later, see section 6.)
3. Copy the key. **Twenty shows it only once.**
4. Open the WebPilot **root** `.env` file (`WebPilotSG/.env`, *not* `twenty/.env`) in a text
   editor and fill in the existing line:
   ```
   TWENTY_API_KEY=paste-the-key-here
   ```
   Save the file. Don't paste the key into chats, tickets or screenshots.

### Step 3: Run the WebPilot setup script (creates the custom fields and pipeline)

```bash
cd WebPilotSG/backend
node --env-file=../.env scripts/twenty-setup.js
```

You should see one line per field, for example `+  Company.webpilotStatus created (SELECT)`,
followed by a summary. It's **safe to run again**: fields that already exist are skipped
(`=`) and never changed.

* `opportunity stages: updated` means the Opportunities pipeline now has the 13 WebPilot stages.
* `opportunity stages: manual` means Twenty refused the change. Follow section 4.2.
* If you only want the Company fields and want to leave the Opportunity stages alone, run:
  `node --env-file=../.env scripts/twenty-setup.js --no-opportunity-stages`

If something goes wrong:

| Message | What to do |
|---|---|
| `TWENTY_API_KEY is empty` | Do step 2 and save the root `.env` |
| `→ 401: Token invalid` | The key was copied wrongly or has expired. Create a new key |
| `→ 403` | The key's role lacks the *Data model* permission. Use the Admin role |
| `fetch failed` / `Is Twenty running?` | Start Twenty: `docker compose up -d` |
| `TYPE MISMATCH` | A field with that name already existed with a different type. Rename or delete it in Settings → Data model, then run the script again |

### Step 4: Make the pipeline board (2 minutes, in the Twenty UI)

The script creates a **WebPilot stage** field on every Company. To see companies as a
board with one column per stage:

1. Open **Companies**.
2. Click the view name at the top-left (usually "All Companies"), then **Add view**
   (or **Create view**).
3. Choose the **Kanban** layout, group by **WebPilot stage**, and name it "Pipeline".

### Step 5: Check it works (handover Phase 2 test)

1. **Companies → + New**: create "Test Kopi Pte Ltd".
2. Open the company and fill in **Website URL**, **Lead source** and **Industry**.
3. **People → + New**: add a contact and set their **Company** to the test company.
4. Change **WebPilot stage** from *Discovered* to *Qualified* to *Contacted*, or drag the card on
   the Pipeline board.
5. On the company page, add a **Task** called "Follow up" with a due date. Optionally set
   **Next follow-up** too.
6. In Companies, click **Filter → WebPilot stage → Contacted** and check that the company appears.
7. When you're done, delete the test company and person.

---

## 2. Everyday commands

Run these from the `WebPilotSG` folder. Twenty starts and stops together with WebPilot.

| I want to... | Command |
|---|---|
| Start everything | `docker compose up -d` |
| See if it's healthy | `docker compose ps` |
| Stop only Twenty (data is kept) | `docker compose stop twentycrm-server twentycrm-worker` |
| Start it again after stop | `docker compose start twentycrm-server twentycrm-worker` |
| See recent logs | `docker compose logs --tail=100 twentycrm-server twentycrm-worker` |
| Check the web server answers | `curl -I http://localhost:3000` (expect `HTTP/1.1 200 OK`) |

> ⚠️ **Never run `docker compose down -v`.** The `-v` deletes the volumes, which means
> **all CRM and WebPilot data is gone for good**. Plain `docker compose down` (without `-v`) is safe but
> usually unnecessary. Prefer `stop` and `start`.

Memory: Twenty uses about 2 GB of RAM (server ≈ 0.9 GB, worker ≈ 1 GB). Stop it when you're
not using the CRM if your Mac feels slow.

---

## 3. What WebPilot stores in Twenty

Custom fields on **Company** are created by `backend/scripts/twenty-setup.js` and defined in
`backend/src/services/twenty/fields.js`.

| Field (label) | API name | Type | Filled by WebPilot from |
|---|---|---|---|
| Domain (built-in) | `domainName` | Links (domain) | business domain. Twenty keeps one company per domain |
| Website URL | `websiteUrl` | Links | the full URL that's audited |
| Industry | `industry` | Text | CSV `industry` |
| Lead source | `leadSource` | Text | CSV `source_name` |
| Lead source URL | `leadSourceUrl` | Links | CSV `source_url` (provenance) |
| Data collected on | `dataCollectedAt` | Date & time | CSV `date_collected` (provenance) |
| WebPilot stage | `webpilotStatus` | Select (13 stages) | business status |
| Audit status | `auditStatus` | Select: Queued / Running / Completed / Failed | latest audit |
| Audit score | `auditScore` | Number | latest audit overall score |
| Proposal status | `proposalStatus` | Select: Draft / Ready / Failed / Archived | latest proposal |
| Proposal package | `proposalPackage` | Text | latest proposal package code |
| Last contacted | `lastContactedAt` | Date & time | last sent outreach email |
| Next follow-up | `nextFollowUpAt` | Date & time | set by you, or by WebPilot later |
| Customer status | `customerStatus` | Text | maintenance subscription status |
| Do not contact | `doNotContact` | Yes/No | opt-outs and the Do-not-contact stage |
| WebPilot business ID | `webpilotBusinessId` | Text | internal link. **Don't edit** |

On **Person**, WebPilot uses only built-in fields: name, email, phone and the company link.
Phone numbers without `+` are treated as Singapore numbers (+65).

**The 13 stages** (WebPilot stage, and the Opportunity pipeline if configured): Discovered,
Needs review, Qualified, Audit pending, Audited, Proposal ready, Approved for outreach,
Contacted, Interested, Negotiating, Customer, Lost, Do not contact.

**Which stage field should I use?**
* **WebPilot stage** on the Company is updated automatically by WebPilot. Use it for the
  Pipeline board.
* **Opportunities** are optional. Create one by hand when you want to track a specific deal
  with an amount and close date. Its *Stage* uses the same 13 stages.

**Heads-up for editing in Twenty:** when WebPilot syncs a business, it overwrites the
fields in the table above, including the company **name**. Make lasting changes in
WebPilot, or expect them to be replaced on the next sync. Notes, tasks, people you add by
hand and the built-in fields that aren't listed above are never touched.

---

## 4. Things the API can't do (or that may need the UI)

### 4.1 Views and boards
Saved views, Kanban boards, column order and filters are UI preferences. Create them as
described in step 4.

### 4.2 Opportunity stages (only if the script printed `opportunity stages: manual`)
1. **Settings → Data model → Opportunities → Stage**.
2. Replace the options with the 13 stages above, in that order. If Twenty asks for an
   API value, use the upper-case form, for example `NEEDS_REVIEW`.
3. Set **Discovered** as the default and **Save**.
4. Any existing opportunities that used a removed stage (New, Screening, Meeting, Proposal)
   must be moved to a new stage.

### 4.3 Turning off features you don't need (optional)
Twenty also has Workflows, Dashboards and email/calendar sync. You can leave them off.
WebPilot doesn't need them.

---

## 5. Backup, update and security

**Back up** (do this before every update):
```bash
cd WebPilotSG
mkdir -p backups
docker compose exec -T twentycrm-postgres pg_dump -U postgres -d default -Fc > backups/twenty-$(date +%F).dump
```
`backups/` is git-ignored. The dump contains prospect data, so keep it on an encrypted disk.

**Update Twenty:** read the release notes at https://github.com/twentyhq/twenty/releases,
back up, change `TAG=` in `twenty/.env` (for example `TAG=v2.75.0`), then run:
```bash
docker compose pull twentycrm-server twentycrm-worker && docker compose up -d && docker compose ps
```
The upstream compose file comes from
`https://raw.githubusercontent.com/twentyhq/twenty/refs/heads/main/packages/twenty-docker/docker-compose.yml`.
If you need a newer copy, save it as `twenty/twenty.compose.yml`. WebPilot's own settings are in
`twenty/webpilot.override.yml` and still apply; if the new file adds a service, add it there too. Keep the name `twenty.compose.yml`: a separately
started Twenty would open the same database twice and could corrupt it.

**Security checklist**
* `twenty/.env` holds `PG_DATABASE_PASSWORD` and `ENCRYPTION_KEY`. Keep it `chmod 600`.
  **If you lose `ENCRYPTION_KEY`, Twenty can't decrypt stored secrets**, so back up
  `twenty/.env` in your password manager.
* Twenty's own PostgreSQL and Redis aren't published to your Mac or your network at all.
  The web app listens only on `127.0.0.1:3000`.
* The Twenty API key lives only in the root `.env`. Rotate it in Settings → Developers if
  it's ever exposed.
* `twenty/.env.example` is the safe, placeholder-only template that gets committed to git.

**Recreating `twenty/.env` from scratch** (only for a brand-new install. A new key can't
read an existing database):
```bash
cd WebPilotSG/twenty
cp .env.example .env && chmod 600 .env
# then replace the two replace_me values:
#   PG_DATABASE_PASSWORD -> output of: openssl rand -hex 32
#   ENCRYPTION_KEY       -> output of: openssl rand -base64 32
cd .. && docker compose config --quiet && docker compose up -d
```

---

## 6. For developers

* Client: `backend/src/services/twenty/client.js` exports `createTwentyClient`,
  `twentyClient` and `TwentyError` (docs/architecture.md §6.1). It uses the REST API
  (`/rest/companies`, `/rest/people`), Bearer auth, a 15 s timeout, and up to 3 retries
  with exponential backoff on 429/5xx (honouring `Retry-After`). Network errors are retried
  only for idempotent methods, so a lost POST never creates duplicates.
* De-duplication: stored Twenty id → `webpilotBusinessId` → `domainName` (Company), and
  stored id → primary email (Person). A domain or email match that belongs to another
  WebPilot business or company throws `TwentyError` with `status: 409` for manual review.
* `upsertCompany` also accepts optional `sourceUrl` and `collectedAt` (provenance fields).
* Filters use Twenty's REST syntax, for example
  `?filter=domainName.primaryLinkUrl[eq]:"shop.sg"`. Twenty stores `domainName` as a
  bare lower-case domain without `www.`, and the client normalises the same way.
* Data-model setup: `backend/src/services/twenty/setup.js` (`POST /rest/metadata/fields`,
  `PATCH /rest/metadata/fields/:id` for the Opportunity `stage` options). Select option
  values must be `UPPER_SNAKE_CASE`, and every option needs a UUID `id`.
* Least privilege: after setup has run, you can create a second key with a custom role
  limited to reading and updating Companies and People, and use that as `TWENTY_API_KEY`.
  Keep the Admin key only for re-running the setup script.
* Tests (mocked `fetch`, no live Twenty needed): `cd backend && npx vitest run test/twenty/`
