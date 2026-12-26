# WebPilot SG — User Guide (plain English)

This guide is for the person who **uses** WebPilot SG day to day. You do not need to be
technical. If something here does not match what you see, ask whoever set it up, or check
[operations.md](operations.md) (the technical guide).

---

## 1. What WebPilot SG does

WebPilot SG helps you find small businesses whose websites could be better, and offer
them your website services — carefully and honestly.

It does five things:

1. **Keeps your list of prospects.** You import businesses from a spreadsheet (CSV).
2. **Checks their websites.** It visits each site safely, measures speed, mobile layout,
   accessibility and search basics, and takes screenshots as evidence.
3. **Explains the results.** A local AI (running on your own computer — nothing is sent
   to an AI company) turns the technical results into plain-English explanations.
4. **Writes a proposal.** It produces a PDF proposal with the findings and one of your
   care packages. **Prices always come from your settings, never from the AI.**
5. **Helps you email — only with your approval.** It drafts an email, but **nothing is
   ever sent until you read it and click Approve**. It also handles unsubscribes.

There are four web pages you will use:

| Page | Address | What it is for |
|---|---|---|
| **WebPilot dashboard** | http://localhost:4000 | Your main screen (everything below) |
| **Twenty CRM** | http://localhost:3000 | Your address book and sales pipeline |
| **Test inbox (Mailpit)** | http://localhost:8025 | While testing, every "sent" email lands here instead of a real inbox |
| — | — | These addresses only work on the computer where WebPilot runs |

---

## 2. Signing in

1. Open **http://localhost:4000** in your browser.
2. Type the dashboard password and click **Sign in**.
   - The password is the `OPERATOR_PASSWORD` line in the private `.env` file.
     Whoever installed WebPilot can show you (the command is
     `grep OPERATOR_PASSWORD .env` in the WebPilot folder).
3. You stay signed in for 12 hours. Click **Sign out** (top right) when you finish.

At the top of every page a coloured bar tells you the email mode:

- **Yellow "Test mode"** — approved emails go to the test inbox, not to real people. Safe to practise.
- **Red "Live sending"** — approved emails go to **real inboxes**. Take care.

It also shows today's **daily sending limit**.

---

## 3. The normal workflow

```
Import businesses → Run website audit → Read results → Create proposal
      → Draft email → Review → Approve (sends) → Handle replies
```

### Step 1 — Add businesses

**Businesses → Import CSV** lets you upload a spreadsheet saved as CSV. The first line must
be these column names (you can download a template on that page):

```
business_name,website_url,industry,contact_name,business_email,phone,source_name,source_url,date_collected,notes
```

- **business_name** is the only required column.
- **source_name / source_url** — where you found this business (for example a business
  directory page). Always fill these in: you need to know where every email address came from.
- After importing you see a summary: how many were created, updated, need review, or failed
  (with the row number and reason for each failure).
- Importing the same file twice does **not** create duplicates — matching websites are merged.
- A business whose name matches an existing one but has no website is marked
  **Needs review** so you can check it is not a duplicate.

To add a single business, use **Businesses → Add a business**.

### Step 2 — Record why you may contact them

Open a business and fill in **Permissibility note**: one or two sentences on *why* it is
appropriate to email this person (for example, "Business email published on their own
website's Contact page for enquiries; B2B offer relevant to their business").

**WebPilot will refuse to send an email without this note.** A public email address is not
automatically permission to send marketing — see [compliance.md](compliance.md).

### Step 3 — Run a website audit

On the business page click **Run audit**. It takes about 30 seconds to 2 minutes. The page
updates by itself.

When it finishes you will see:

- **Report summary** — a grade from A to F, five clear answers and what to fix first. This is
  what the business owner sees. One serious problem, such as a very slow page, limits the grade.
  Open **All checks in the report** to see every check, including up to 4 other important pages
  such as Contact or Products. The speed test covers the home page only.
- **Technical scores** out of 100 — 90+ is good, 50–89 needs work, under 50 is poor.
- **Findings** — grouped from most to least important, each with the evidence and a suggested fix.
- **Screenshots** — how the site looked on a laptop and on a phone.

About a minute later an **AI interpretation** appears (labelled as AI). Read it before
using it — it should only explain the findings above it, never add new ones.

An audit can be refused. Common reasons, in plain words:

| Message mentions | What it means |
|---|---|
| robots.txt | The website asks automated tools not to visit. WebPilot respects that. |
| access restricted (401/403/429) | The site blocked the visit or needs a login. WebPilot does not get around this. |
| not a public address | The address points to a private or internal computer. Blocked for safety. |
| timed out | The site was too slow. Try again later. |

### Step 4 — Create a proposal

On the audit page choose a package and click **Create proposal**. You can let WebPilot
use the AI's suggestion, or pick one yourself. Then **Download PDF** to read it.

The PDF starts with a one-page summary, then what to fix first, security, Google basics and
next steps. Your package and price follow, with the technical details at the back. The wording
is fixed text, not written by the AI. To give an older proposal the new layout, open it and
click **Regenerate**.

> The package prices (S$79 / S$149 / S$249 a month) and their limits are **starting
> guesses**. Check them — and the "emergency work" rate, which is still blank — before
> sending a proposal to a real business.

### Step 5 — Draft and approve the email

On the proposal click **Draft outreach email**. Then go to **Emails to approve**.

1. Open the draft. You see **exactly** what will be sent, including the footer with your
   business identity and an unsubscribe link.
2. Edit the recipient, subject or text if needed and click **Save changes**. Write plain text:
   the branded design is added for you, and lines starting with "- " appear in the findings box.
3. Click **Approve and send**. A confirmation box repeats who it goes to — tick the box to
   confirm you reviewed it, then send.

Before sending, WebPilot checks automatically:

- the address is valid and is **not** on the do-not-email list;
- the business is not marked *Do not contact* or *Lost*;
- you recorded where the address came from and why contact is permissible;
- this person was not emailed in the last 30 days;
- today's **daily sending limit** has not been reached;
- live sending is switched on (otherwise it only goes to the test inbox).

If anything fails, the email is marked **Blocked** and the reasons are listed. Fix the
problem (for example, add the permissibility note) and approve again.

### Step 6 — Replies and unsubscribes

- If someone clicks the unsubscribe link, or replies **STOP** (or "unsubscribe", "remove me"…),
  WebPilot automatically adds them to the **Do-not-email list**, marks the business
  *Do not contact*, and cancels any waiting emails to them. This cannot be overridden by the AI.
- Other replies go to **Replies**, where the AI suggests a label (*Interested*, *Question*,
  *Not interested*). **You** confirm or change it.
- While testing you add replies by hand: **Replies → Record a reply by hand**.

### The Do-not-email list

**Do-not-email list** shows everyone who must never be emailed. You can add an email address
or a whole domain. Remove an entry only if you are certain (for example, it was added by
mistake) — removing someone who opted out may break the law.

---

### The Activity page

**Activity** lists what you, the AI and the system have done, newest first. Use the tabs to see
only **You**, **AI** or **System**, and the **Show** list to pick a subject such as emails.
**API** means another program that used WebPilot's key. A failed sign-in shows as **Unknown**,
because WebPilot cannot tell who typed the wrong password.

## 4. The daily sending limit

To keep outreach small and personal, WebPilot sends at most **10 emails per day** by default
(from midnight Singapore time, counting emails already sent today plus approved ones waiting
to send). When the limit is reached, further approvals are blocked with a clear message —
approve them again tomorrow.

The limit is changed by whoever runs WebPilot (setting `OUTREACH_DAILY_SEND_LIMIT` in `.env`;
`0` means no limit).

---

## 5. Using Twenty CRM

Twenty (http://localhost:3000) is your address book and sales pipeline. Click **Open CRM** in the
left menu to open it, or **View in CRM** on a business page to go straight to that company. Twenty
has its own sign-in, separate from WebPilot. WebPilot copies a
**summary** of each business there automatically: its stage, audit score, proposal status,
last-contacted date and whether it is *Do not contact*. Use Twenty for notes, tasks and
follow-up reminders.

> WebPilot updates its own fields in Twenty each time something changes, so edit those
> fields in WebPilot, not in Twenty. Your notes, tasks and extra people in Twenty are never touched.

First-time Twenty setup is in [twenty/NOTES.md](../twenty/NOTES.md).

---

## 6. Good habits

- Only add businesses you have a genuine reason to contact, and record where you found them.
- Read every email before approving. You are responsible for what is sent.
- Check proposals for accuracy — automated scores are a snapshot, not a guarantee.
- Never promise "unlimited" work, guaranteed rankings or compliance certification.
- Respect opt-outs immediately; never remove someone from the do-not-email list to contact them again.
- Keep the computer running WebPilot locked — the data includes people's contact details.

## 7. When something goes wrong

| Problem | Try this |
|---|---|
| Dashboard does not open | WebPilot may not be running. Ask your technical person to run `docker compose up -d` in the WebPilot folder. |
| "Incorrect password" | Check the `OPERATOR_PASSWORD` value in `.env`. After 10 wrong tries, wait 15 minutes. |
| Audit stays "Queued" | The background worker may be stopped — see [operations.md](operations.md) → Troubleshooting. |
| No AI interpretation | Ollama (the local AI) may not be running. The audit and proposal still work without it. |
| Email shows "Blocked" | Read the reasons on the email page, fix them, and approve again. |
| Nothing in the test inbox | Open http://localhost:8025. If the email shows "Sent" in WebPilot it will be there. |
