# WebPilot SG: to-do list

Added 26 December 2026. Priority: as soon as possible.
Suggested build order: **2 → 3 → 1**. A convincing audit makes every email stronger, replies need
handling before volume grows, and automatic lead finding needs a legal decision first.

## 1. Find Singapore businesses and contact them automatically

**Goal:** the system finds businesses and their public contact details, emails them, and keeps the
CRM up to date without manual work.

**Today:** leads come from CSV import or are typed in. Emails need approval. CRM sync runs
after each change (business, audit, proposal, sent email, opt-out), but not on a schedule.

- [ ] Choose the business data source (official API or licensed data) and check its terms, cost and storage rules
- [ ] Scheduled search by industry and area, with duplicates merged
- [ ] Find each business's website and public contact details, recording the source and date
- [ ] Audit new leads automatically, then rank them and say why
- [ ] Prepare the proposal and email draft automatically
- [ ] Sending: approve in batches, or fully automatic (see decisions)
- [ ] Scheduled CRM sync that also retries failed syncs
- [ ] Dashboard view of each run: found, skipped, audited, drafted, sent

**Decide first**
- [ ] **Legal:** get advice on collecting emails automatically. Singapore's Spam Control Act prohibits
      sending to addresses gathered with address-harvesting software, and bulk email has extra rules.
      See [compliance.md](compliance.md).
- [ ] **Approval:** keep human approval, or allow automatic sending? Today nothing sends without it.
- [ ] **Budget** for the data source, and how many leads and emails per day.

## 2. A deeper, more convincing website audit

**Goal:** a report a business owner understands and wants to act on.

**Today:** all three stages are built: grade, five clear answers, plain-English fixes, a new PDF, the
new security, SEO, phone and AI search checks, and up to 5 pages per audit. Audits made before
stage 3 must be run again to show the new checks.

- [x] **Plain-English findings:** what it is, why it costs customers, how to fix it
- [x] **Summary page:** overall grade, top 3 problems, clear answers (phones, speed, security, Google).
- [x] **Mobile:** clear answer, phone screenshot, tap target size, sideways scrolling, text size
- [x] **Security:** HTTPS, main security headers, mixed content, outside code, certificate expiry, insecure cookies, exposed or outdated software, email spoofing protection (SPF, DMARC), old encryption, form safety
- [x] **SEO:** titles, descriptions, headings, sitemap, canonical links, image descriptions, social previews, local business details
- [x] **AEO (AI search):** structured data, FAQ content, clear business facts, whether AI crawlers are allowed
- [x] **Check several pages:** the home page plus up to 4 important ones (the speed test covers the home page only)
- [x] Redesign the proposal PDF around this, using the screenshots
- [ ] Optional: compare with 2 or 3 local competitors

**Limit:** passive checks only (what any visitor can see). Active security testing needs the
owner's written permission.

## 3. Tailored pitches, replies, meetings and follow-ups

**Goal:** each email fits the business, replies are captured automatically, and interested people can
book a meeting or get a timely follow-up.

**Today:** one fixed email template. Replies are entered by hand or through a webhook. The local AI
suggests a label for each reply, and STOP is handled automatically.

- [ ] AI-tailored email using the business's industry and its most important findings, with facts and prices still coming from the system
- [ ] Capture replies automatically from the mailbox
- [ ] Suggest a reply for interested people and questions
- [ ] Meeting booking link, with the meeting saved to the calendar and CRM
- [ ] Follow-ups if there is no reply, stopping as soon as someone replies or opts out
- [ ] Change the 30-day repeat rule so planned follow-ups are allowed
- [ ] Update the CRM stage and next follow-up date from replies and meetings
- [ ] Dashboard results: sent, replied, interested, meetings, customers

**Decide first**
- [ ] Email provider and mailbox (Google Workspace, Microsoft 365 or other)
- [ ] Booking tool (Google Calendar, Microsoft Bookings, Calendly or Cal.com)
- [ ] How many follow-ups, and how far apart
