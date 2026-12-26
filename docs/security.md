# Website auditing security (browser isolation and SSRF protection)

## In plain English

WebPilot SG opens other people's websites in a real browser so it can take screenshots and
measure speed, accessibility and SEO. A website is a stranger's code, so we treat it as
untrusted. The danger is that a website (or a sneaky link, redirect or script on it) tricks
our browser into visiting something **private** instead — your Mac, the WebPilot database,
your home router, or a cloud server's secret "metadata" address. This kind of attack is
called **SSRF** (server-side request forgery).

How we stop that:

* **The browser lives in its own locked box.** It runs in a separate Docker container
  (`webpilot-browser-worker`) with no published port, a 2 GB memory cap and 2 CPUs. It is not on
  the network where the database, Redis and Mailpit live, so it cannot even look them up.
* **Every single connection is checked at a gate.** All browser traffic goes through a
  small checkpoint (an "egress proxy") inside that container. Before any connection, the
  checkpoint looks up the website's address itself and refuses anything private, local or
  reserved. Then it connects to **exactly the address it checked**, so a website cannot
  swap the address at the last second (a trick called *DNS rebinding*).
* **Only normal websites.** Only `http://` and `https://` on the standard ports 80 and 443.
* **Polite and honest.** The browser identifies itself as `WebPilotSG-Audit`, obeys the
  site's `robots.txt`, never logs in, never fills forms, never solves CAPTCHAs, and stops
  if a site says "access denied" (HTTP 401/403/429).
* **Strict time and size limits.** An audit is killed after about 2½ minutes; downloads are
  refused; there are caps on how many requests and how many megabytes one audit may use.
* **Nothing is remembered between audits.** Every audit starts a brand-new browser with no
  cookies, logins or saved data, and throws it away afterwards.

If an audit is refused, the dashboard shows the reason (for example *"robots.txt disallows
this URL"* or *"Address 10.0.0.1 is not a public internet address"*). That is the safety
system working, not a bug.

---

## Technical design

### Components

| Piece | File | Role |
|---|---|---|
| URL policy | `browser-worker/src/url-safety.js` | Scheme/port/host rules, IP classification, DNS validation of **all** A/AAAA records |
| Egress proxy | `browser-worker/src/proxy.js` | Per-audit HTTP + CONNECT forward proxy on `127.0.0.1:<random>`; validates and pins every connection |
| Safe fetch | `browser-worker/src/safe-fetch.js` | Server-side requests (robots.txt, link checks) with per-hop validation and IP pinning |
| Browser | `browser-worker/src/browser.js` | Chromium launch flags and disposable contexts |
| Lighthouse | `browser-worker/src/lighthouse.js` | Separate Chrome (fresh temp profile) forced through the same proxy |
| Site checks | `browser-worker/src/site-checks.js` | Certificate and TLS handshakes to the validated IP, SPF/DMARC/MX DNS lookups, sitemap through the safe fetcher. Passive only |
| Orchestration | `browser-worker/src/auditor.js` | robots.txt → desktop load → mobile load → other pages and link sample → Lighthouse, under one deadline |
| Other pages | `browser-worker/src/pages.js` | Picks and opens up to 4 same-site pages. Never opens cart, login, account or logout pages, or links with a query string |
| HTTP API | `browser-worker/src/server.js` | `POST /audit` (Bearer token, timing-safe), `GET /health`, concurrency limit |
| Backend pre-check | `backend/src/services/audit/url-precheck.js` | Cheap syntax/host check before queueing (the worker is the authority) |

### Destination policy (`url-safety.js`)

* Schemes: `http`, `https` only. URLs with embedded credentials are refused.
* Ports: **80 and 443 only** (`ALLOWED_PORTS`). 8080/8443 are intentionally not allowed: small
  business sites do not need them and they are common for internal admin services.
* Hostnames refused without DNS: `localhost`, any single-label name (Docker service names such as
  `webpilot-backend`, `webpilot-postgres`, `twentycrm-server`), and suffixes `.localhost .local .internal
  .lan .home .corp .intranet .private .arpa .home.arpa .localdomain .test .example .invalid .onion`
  (covers `host.docker.internal`, `metadata.google.internal`).
* IP addresses: an **allow-list of public unicast space**, implemented with `net.BlockList`.
  * IPv4 refused: `0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16 (link-local + metadata
    169.254.169.254), 172.16/12, 192.0.0/24, 192.0.2/24, 192.31.196/24, 192.52.193/24,
    192.88.99/24, 192.168/16, 192.175.48/24, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4
    (multicast), 240/4 (reserved + broadcast)`.
  * IPv6: only `2000::/3` (global unicast) is eligible, minus `2001::/23`, `2001:db8::/32`,
    `2002::/16` (6to4), `3fff::/20`. Everything else — `::`, `::1`, `::ffff:0:0/96`
    (IPv4-mapped), `64:ff9b::/96` (NAT64), `fc00::/7` (ULA), `fe80::/10`, `ff00::/8` — is refused.
* Odd IPv4 spellings (`2130706433`, `0x7f.1`, `0177.0.0.1`, `127.1`) are normalised by the WHATWG
  URL parser to dotted form before the check.
* DNS: `dns.lookup(host, {all: true})` (5 s timeout). **If any returned address is non-public the
  whole name is refused** — a mixed answer is a classic rebinding trick.

### Every connection goes through the proxy

Chromium (Playwright) and Lighthouse's Chrome are launched with
`--proxy-server=http://127.0.0.1:<port>` and `--proxy-bypass-list=<-loopback>`. The `<-loopback>`
rule removes Chromium's built-in exemption for `localhost`/`127.0.0.1`, so even loopback
requests must pass the proxy (where they are refused). With an HTTP proxy configured, Chromium
does no DNS resolution of its own — the proxy decides where each connection goes.

For each request the proxy:

1. parses the target (absolute-form URL for `http://`, `host:port` for `CONNECT`),
2. enforces the port allow-list and hostname rules,
3. resolves the name **itself** and validates every address,
4. opens the TCP socket to **that exact IP** (`dial({host: <validated IP>, port})`) — there is no
   second lookup, so DNS rebinding between "check" and "connect" is impossible.

This covers the first navigation, **every redirect hop**, sub-resources, iframes, `fetch`/XHR,
`<img>` beacons and later navigations — each is a new request through the proxy. HTTPS stays
end-to-end encrypted inside the `CONNECT` tunnel and Chromium still verifies the certificate
against the real hostname; the proxy only chooses (and validates) the destination IP.

A refused plain-HTTP request gets `403` with header `x-webpilot-egress: blocked`; a refused tunnel
gets `403` on the CONNECT (Chromium reports `ERR_TUNNEL_CONNECTION_FAILED`). If the **main
navigation** ends in either, the audit is refused with *"The site redirected to a disallowed
destination"* (HTTP 422 to the backend).

### Other browser hardening

* A **new browser process per audit** and a new incognito context per load; no persistent profile,
  cookies or credentials. Lighthouse uses chrome-launcher's fresh temporary profile, deleted after.
* Downloads refused (`acceptDownloads: false`; `Browser.setDownloadBehavior: deny` for Lighthouse's Chrome).
* Service workers blocked (`serviceWorkers: 'block'`).
* WebSockets closed by Playwright (`routeWebSocket` → close 1008); plain `ws://` upgrades are refused
  by the proxy. (`wss://` inside Lighthouse's Chrome would still go through the proxy and its checks.)
* WebRTC limited to proxied TCP (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`) and
  `RTCPeerConnection` removed from pages, so pages cannot open UDP to internal hosts.
* QUIC disabled; background networking, component updates, sync and extensions disabled.
* Requests per page capped (300) via `context.route`; non-http(s) requests aborted.
* No form filling, no clicks, no logins, no CAPTCHA solving. HTTP 401/403/407/429 on the page → refused.
* Page content is **data**: text copied into findings is stripped of control characters and truncated;
  nothing on the page is ever interpreted as an instruction (important for the AI step in Phase 6).

### Limits

| Limit | Value | Where |
|---|---|---|
| Whole audit wall clock | 150 s (`AUDIT_TIMEOUT_MS`) — on expiry every browser/Chrome is killed | `auditor.js` |
| Navigation timeout | 30 s per load (+5 s network-idle grace) | `auditor.js` |
| Lighthouse | 75 s, `maxWaitForLoad` 35 s; Chrome killed on timeout | `lighthouse.js` |
| Requests per page | 300 | `browser.js` |
| Requests + tunnels per audit | 1500 | `proxy.js` |
| Plain-HTTP response size | 15 MB | `proxy.js` |
| Bytes per HTTPS tunnel | 40 MB | `proxy.js` |
| Total bytes per audit | 200 MB | `proxy.js` |
| robots.txt / link-check bodies | 500 KB / 64 KB, 10 s / 8 s | `robots.js`, `auditor.js` |
| Site checks | 2 TLS handshakes (6 s), 3 DNS lookups, up to 4 sitemap requests (64 KB, 6 s each); a failure never fails the audit | `site-checks.js` |
| Other pages | 4 pages, one at a time, 15 s each, 40 s together; stops when half the proxy budget is used; a failure never fails the audit | `pages.js`, `auditor.js` |
| Links checked | 10 same-site links, 3 at a time, robots-respecting | `auditor.js` |
| Concurrency | `MAX_CONCURRENCY` (default 1); extra requests get `429` + `Retry-After` | `server.js` |
| Container | `mem_limit: 2g`, `cpus: 2`, `shm_size: 1gb` | `docker-compose.yml` |

PID 1 is `tini`, so Chrome helper processes are reaped (no zombie build-up).

### robots.txt

Fetched through the same safe fetcher before any browser starts (RFC 9309): a group for
`WebPilotSG-Audit` wins, otherwise `*`. 2xx → rules apply; 4xx → allowed; 5xx → refused. If the
page redirects to another origin, that origin's robots.txt is checked too. Same-site links are
only checked if robots.txt allows them.

### Network layout (defence in depth)

`webpilot-browser-worker` is only on the `audit` Docker network (shared with `webpilot-backend` and `webpilot-worker`),
**not** on `internal` (Postgres, Redis, Mailpit) or `twentycrm` (Twenty), and its port is never published. Even if the
proxy were bypassed, the database and Redis names do not resolve from that container. Backend
containers on the `audit` network have private (`172.x`) addresses, which the policy refuses.

### Backend side

* `POST /api/audits` runs `precheckAuditUrl` (scheme, credentials, port, obvious private IPs and
  local names) and returns `422` immediately; the worker re-checks everything with DNS.
* The worker token (`BROWSER_WORKER_TOKEN`) is compared in constant time; requests without it get `401`.
* The audit job stores only a short error message (never a stack trace). `422` refusals mark the
  audit `FAILED` without retry; network errors, `429` and `5xx` are retried by BullMQ (3 attempts).
* Screenshots and Lighthouse JSON are written only through `lib/storage.js` (fixed areas, safe file
  names, no path traversal) and served only to authenticated users.

### Known limitations / recommended hardening

* **Chromium's own sandbox is off** inside Docker (Playwright's default; it needs extra kernel
  privileges). The container is the isolation boundary. To turn it on, add Playwright's Chrome
  seccomp profile (`security_opt: [seccomp=…]`) and set `CHROMIUM_SANDBOX=true`; tested: without the
  profile, launching with the sandbox fails.
* Container hardening not yet in `docker-compose.yml` but verified to work with this image:
  `read_only: true` + `tmpfs: /tmp`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
  `pids_limit: 512`.
* There is no container-level egress firewall (e.g. iptables) — the proxy is the enforcement point,
  and the browser has no other route configured. A host/network firewall that blocks RFC1918 and
  link-local egress from the `audit` network would add a second layer.
* Per-response size limits for HTTPS are enforced per tunnel (one HTTP/2 connection can carry many
  responses), plus the per-audit total.

### How to verify (operators / reviewers)

```bash
# Unit tests (no network): URL policy, proxy, checks, robots
cd browser-worker && npm test

# Build and start the worker (port is not published)
docker compose build webpilot-browser-worker && docker compose up -d webpilot-browser-worker

# From inside the container, ask it to audit something it must refuse (expects 422):
docker compose exec webpilot-browser-worker node -e '
fetch("http://127.0.0.1:4100/audit",{method:"POST",
 headers:{authorization:"Bearer "+process.env.BROWSER_WORKER_TOKEN,"content-type":"application/json"},
 body:JSON.stringify({url:"http://169.254.169.254/latest/meta-data/"})})
 .then(async r=>console.log(r.status, await r.text()))'
```
