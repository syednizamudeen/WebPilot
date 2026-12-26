# Outreach compliance checklist (Singapore)

> **This is not legal advice.** It is a practical checklist written by the people who
> built this software, based on our general understanding of Singapore rules at the time
> of writing. Laws, regulations and guidance change. Before you email any prospect,
> **get advice from a qualified Singapore lawyer or compliance professional** about
> your specific outreach model. You — the operator — are responsible for every email
> you approve.

This page is for the person who approves outreach emails in WebPilot SG. It explains:

1. which rules are likely to matter,
2. what the software enforces automatically, and
3. what **you** must decide before clicking **Approve**.

---

## 1. The rules that are likely to matter

Plain-English summaries only. Read the official sources (links at the end) and ask an adviser.

### Spam Control Act (SCA)

* Covers *unsolicited commercial electronic messages* (including email) with a
  Singapore link — for example, sent from or to Singapore.
* Its strictest duties apply to messages sent **in bulk**. As we understand it, "bulk"
  is measured by how many messages with the same or similar subject go out over a day,
  a month and a year. Check the current thresholds with your adviser.
* For bulk unsolicited commercial email, the Act expects things such as: a working
  unsubscribe facility, honouring unsubscribe requests promptly, accurate sender and
  subject information, and a label such as `<ADV>` in the subject line.
* It also prohibits sending to addresses obtained with address-harvesting software or
  dictionary attacks.

**WebPilot SG is designed for a small number of individual, personalised emails, not
bulk campaigns.** If your volume grows, the bulk duties may apply — stop and get advice.

### Personal Data Protection Act (PDPA)

* Covers how organisations collect, use and disclose personal data.
* *Business contact information* (for example a work email given for business
  purposes) is treated differently from personal data in many PDPA obligations — but a
  personal email address on a sole-proprietor's website may not be "business contact
  information". Check with your adviser.
* Even where an exception applies, keep only what you need, protect it, and delete it
  when no longer needed.

### Do Not Call (DNC) provisions

* The DNC Registry rules apply to marketing messages sent to **Singapore telephone
  numbers** (voice calls, SMS/MMS, fax), not to email.
* WebPilot SG only sends email. If you ever add calls or SMS, check the DNC Registry
  and the B2B rules first.

### A public email address is not consent

Finding an email address on a website or directory does **not** by itself mean the
owner agreed to receive marketing. That is why the software makes you record *where*
the address came from and *why* you believe contacting it is permissible.

---

## 2. What the software enforces automatically

These checks run when you click **Approve**, and **again** in the background just
before the email is actually sent. If any check fails, the message is set to
**BLOCKED** and you see every reason at once.

| Check | What it means |
|---|---|
| Human approval | Nothing is sent unless a person approves it with an explicit confirmation (`{ "confirm": true }`). AI never sends or approves. |
| Valid recipient | The recipient email exists and looks like a real address. |
| Suppression list | The recipient email, its domain, or the business's website domain is not on the suppression list. |
| Business status | The business is not marked **DO_NOT_CONTACT** or **LOST**. |
| Contact source recorded | The message records where the email address came from. |
| Permissibility note recorded | The message records *your* reason why contacting this person is permissible. |
| No repeat within 30 days | No other email was sent (or is being sent) to the same recipient in the last 30 days. |
| One message per proposal + recipient | A database rule (idempotency key) prevents creating the same outreach twice. |
| Sends exactly once | The sender claims a message before sending, so a retry or double-click cannot send it twice. |
| Daily sending limit | At most `OUTREACH_DAILY_SEND_LIMIT` emails per day (default 10, counted from midnight Singapore time, including ones already approved and waiting to send). Set it to `0` to turn the limit off. The limit helps keep volume small; it does **not** decide whether you are "bulk" under the Act. |
| Live-sending safety switch | Emails only go to the local test inbox (Mailpit) unless `OUTREACH_LIVE_SENDING=true` is set in `.env`. |

Every email the software sends automatically includes a footer with:

* your sender identity (`MAIL_SENDER_IDENTITY`) and reply address,
* why the recipient is receiving it (including the recorded contact source),
* a one-click **unsubscribe link**, and
* a line saying they can reply STOP.

Emails are sent as a branded design plus a plain-text copy. They contain no images and no tracking.

It also adds the standard `List-Unsubscribe` email headers so mail apps can show an
unsubscribe button.

### Opt-outs

An opt-out is applied **immediately and automatically** when any of these happen:

* the recipient clicks the unsubscribe link and confirms,
* a reply says STOP, unsubscribe, opt out, remove me, do not contact, etc.
  (detected by fixed rules — **not** by AI),
* you mark a reply as **OPT_OUT** when reviewing it.

An opt-out:

1. adds the email to the suppression list,
2. sets the business to **DO_NOT_CONTACT**,
3. blocks every not-yet-sent message to that address.

AI may label other replies (interested, question, not interested, unknown) to help you
sort them. AI can never undo an opt-out. Only a person can remove a suppression entry,
and that action is logged.

### Records kept

Every draft, edit, approval, block, send, failure, reply, review and opt-out is written
to the activity log with who did it and when. The outreach record keeps the contact
source and your permissibility note.

---

## 3. What you must decide (the software cannot)

Before you approve each email, ask yourself:

- [ ] **Have I had qualified advice** on whether my outreach model is allowed? (Do this once, and again if the model changes.)
- [ ] **Is the recipient a business address used for business purposes**, not someone's personal email?
- [ ] **Is my permissibility note honest and specific?** e.g. "Listed as general business enquiries address on their own website contact page; message is a one-off, relevant offer about their website." Avoid vague notes like "public email".
- [ ] **Did I get the address legitimately?** Never from harvesting tools, scraped lists, bought lists or guessed addresses (e.g. trying info@, sales@ …).
- [ ] **Is the message truthful and not misleading?** Check the findings, the package name and price in the body. Edit anything AI-assisted or generic.
- [ ] **Is the subject line accurate?** It must reflect the content.
- [ ] **Is the sender identity correct?** Check `MAIL_SENDER_IDENTITY`, `MAIL_FROM_NAME` and `MAIL_FROM_ADDRESS` in `.env` describe your real business and a mailbox you monitor.
- [ ] **Am I staying small?** No bulk campaigns. If you are sending many similar emails per day or month, stop and check the Spam Control Act bulk rules (including the `<ADV>` subject label, which this software does **not** add).
- [ ] **Will I read replies and act on opt-outs?** Check the replies queue regularly; review anything the software marked UNKNOWN.
- [ ] **Do I have a retention plan?** Delete prospect data you no longer need.

Only turn on `OUTREACH_LIVE_SENDING=true` after you have worked through this list and
tested the full flow (approve → Mailpit → unsubscribe → reply STOP) on your own
addresses.

---

## 4. Official sources to read

* Spam Control Act 2007 — Singapore Statutes Online: https://sso.agc.gov.sg/Act/SCA2007
* PDPC (Personal Data Protection Commission) — PDPA overview, advisory guidelines and
  the Do Not Call Registry: https://www.pdpc.gov.sg
* IMDA (Infocomm Media Development Authority) — spam control: https://www.imda.gov.sg

Again: **this page is not legal advice.** Get qualified Singapore legal or compliance
advice if you are unsure about anything above.
