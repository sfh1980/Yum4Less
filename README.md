# Yum4Less

Yum4Less helps people find **affordable dinner ideas** using nearby grocery stores, weekly-sale data, and practical filters (budget, dietary, single-store vs multi-store shopping). Ranked totals are **estimates** — verify in store before checkout.

**Beta v1** accepts continental US ZIP codes and browser geolocation. The map and store context work broadly; **ranked meal estimates** use **Kroger-family banners, Aldi, Publix, Food Lion, Walmart, and Whole Foods** when daily ingest and promotion gates pass. **Dollar General** and **Lidl** dinner totals use a weekly ad for the ZIP, not that store. Dollar General totals show only when it is the main grocery stop nearby. **Walmart** is ranked when a flyer feed and the same promotion gates pass. Tier C — map/context only — is normal when floors do not pass, and for BJ's and other chains without a sale feed.

> **Other docs:** [`docs/shopper-workflows.md`](docs/shopper-workflows.md) — shopper path catalog · [`PROJECT_CONTINUITY.md`](PROJECT_CONTINUITY.md) — project history, [**redesign plan**](PROJECT_CONTINUITY.md#redesign--locked-plan-2026-06-25), decisions, verification snapshot · [`docs/redesign/redesign-analysis-handoff.md`](docs/redesign/redesign-analysis-handoff.md) — redesign slice handoff summary · [`AGENTS.md`](AGENTS.md) — Cursor agents, MCP, test gates · [Customer feedback](docs/feedback-path.md) · [Owner ZIP intake](docs/owner-zip-intake.md) · Obsidian vault `C:\Users\sfh19\OneDrive\Documents\Obsidian Vault` — durable notes at `Projects/Yum4Less/Yum4Less Home.md`

---

## Active redesign (2026-06-25)

**Slices 1–5** and shell **D1–D6** are **shipped**. Full locks and history → [`PROJECT_CONTINUITY.md` → Redesign plan](PROJECT_CONTINUITY.md#redesign--locked-plan-2026-06-25).

**What shipped:** onboarding wizard + 6-tab shell, stacked accordion results, TheMealDB dinners with a full recipe page, grocery-pin store scope, ingredient gate, map overlay, session pantry, device-local Saved, Theme C/D tokens (D7). Step-by-step shopper path → [`docs/shopper-workflows.md`](docs/shopper-workflows.md).

**Still deferred:** Cross-device saved meals (needs accounts; paused). Cuisine chips (R11) shipped 2026-09-15 — curated chips hide until enough dinners match.

## Nationwide de-hardcoding (2026-08-27)

**A, B1, B2, C, and membership DB-wins are current in repo and on live** (TrueNAS `025`/`026` **2026-08-27**; Walmart ranked `028`; Lidl map-context `030`; Dollar General ranked `031`). Live paste-back **2026-09-14**. Plan and remaining work → [`docs/audits/de-hardcoding-nationwide-db-driven-plan-2026-08-12.md`](docs/audits/de-hardcoding-nationwide-db-driven-plan-2026-08-12.md).

| Slice | Status |
|---|---|
| **A** — no silent ZIP `23111` | Shipped |
| **B1** — `active_markets` + `zip_geocode_cache` | Shipped (`025`) |
| **B2** — `chain_registry` + `/owner` Coverage | Shipped (`026`) |
| **C** — `/owner` Markets ZIP check + activate | Shipped (no new migrate; reuses `025`) |
| **Slice D** — OSM↔official proximity matcher | In repo (provisional aliases only; AUTO_CONFIRM and shopper expand **OFF**) |
| **Membership** — dinner attempts + fail-loud ingest from `chain_registry.shopper_ranked` | Shipped (live `030`/`031` applied) |

Ingest reads `active_markets` (overlay unset). Local `yum4less_dev` holds the 18-ZIP Richmond set as of **2026-10-06**. Last confirmed yum4less.com pair is `23111` + `23220` (2026-09-14 paste). Dinner attempts follow `chain_registry.shopper_ranked`; match/confidence/freshness floors stay in code. C does **not** auto-queue shopper ZIPs. Live ledger is **000–013, 015–059** (`014` is the CI bootstrap file under `db/ci`, not a live migration). Current product status → [`PROJECT_CONTINUITY.md`](PROJECT_CONTINUITY.md) Resume.

---

## Quick start (ZIP `23111`) — current UI

**Normal owner path:** Postgres + **daily live ingest** (scheduled scripts write retailer/OSM data; public APIs stay cache-only on reads).

### Production-like stack (app + db via Compose) — preferred for demo / homelab prep

Both the Next.js app and Postgres run as containers. App listens on **loopback only** (`127.0.0.1:3000`); Postgres on `127.0.0.1:5433` (SS-1).

```bash
# Copy .env.example → .env.local and set GEOCODIO_API_KEY + KROGER_CLIENT_ID + KROGER_CLIENT_SECRET
# (Compose loads .env.local when present; DATABASE_URL inside the app container points at service `db`)
docker compose up --build
# or: npm run compose:up
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Local Compose ingest still runs on the **host** (Node + Playwright) against `localhost:5433`. TrueNAS uses a **dedicated ingest container** — see [`docs/homelab-deploy.md`](docs/homelab-deploy.md) §10.

### Local hot-reload development (superseded for full-stack / demo; still valid for UI iteration)

Use this when you need `next dev` HMR. Postgres stays in Docker; the app process runs on the host.

```bash
npm install
# Copy .env.example → .env.local (DATABASE_URL → localhost:5433)
npm run setup:local   # .env.local, db:up, live scheduled ingest when keys are set
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). First-run vs returning-visit shopper path → [`docs/shopper-workflows.md`](docs/shopper-workflows.md).

If port **3000** is already in use, start the app on another port and point Playwright or your browser at it:

```bash
npm run dev -- -p 3001
# Browser: http://localhost:3001
# Playwright against an already-running dev server:
# PowerShell: $env:PORT="3001"; $env:PLAYWRIGHT_SKIP_WEBSERVER="1"; $env:PLAYWRIGHT_BASE_URL="http://127.0.0.1:3001"; npm run test:e2e
```

**Manual equivalent (live, host app):** `npm run db:up` → copy `.env.example` to `.env.local` with keys → `npm run ingest:weekly-ads:scheduled` → `npm run dev`.

**Without live ingest keys:** `setup:local` starts Postgres only. Run `npm run ingest:weekly-ads:scheduled` after adding keys, or use **CI/rehearsal** fixture ingest (`npm run ingest:weekly-ads:fixture`) — deterministic tests only, not the daily owner workflow.

Without Postgres + ingest, ranked pricing stays empty and map pins remain bootstrap seed coordinates.

### Prerequisites

- Node.js **22.x** (matches CI / `package.json` `engines` / app Docker image)
- npm
- Docker Desktop (or compatible runtime) for Compose (`app` + `db`)

---

## What the app does today

*Redesign slices 1–5 + D1–D7 shipped — see [Active redesign](#active-redesign-2026-06-25) for deferred items. Shopper steps and branches → [`docs/shopper-workflows.md`](docs/shopper-workflows.md).*

Yum4Less discovers nearby stores, ranks **TheMealDB** recipes that have a full recipe page against ingested prices where gates allow, and shows **Est.** totals with trust labels. Unselected stores are out of scope.

**v1 production-ranked chains:** Kroger-family banners (official API + weekly-ad fallback; Harris Teeter stays Harris Teeter), Aldi, Publix, Food Lion, Walmart, and Whole Foods when promotion gates pass. Same floors for every ranked banner. Dollar General and Lidl use a weekly ad for the ZIP, not that store; Dollar General dinner totals only when no other ranked grocer is nearby. Walmart is ranked when a flyer feed and the same promotion gates pass. BJ's and other chains without a sale feed remain map context only. Target stays map context until a free locator resolves its stores.

**Not shipped:** user accounts, live checkout prices, cross-device Saved persistence. Cuisine chips (R11) **shipped** (curated + hide-empty; needs live `033`). Device-local Saved and Section H tab restyle **are** shipped. **Shipped on hardware:** TrueNAS Custom App (`db`+`app`+`ingest`), Watchtower, Cloudflare Tunnel at [`https://yum4less.com`](https://yum4less.com) — see [`docs/homelab-deploy.md`](docs/homelab-deploy.md).

Current snapshot and gaps → [`PROJECT_CONTINUITY.md` → Resume](PROJECT_CONTINUITY.md#resume-as-of-2026-09-22).

---

## Stack

- Next.js, TypeScript, CSS Modules / global CSS
- PostgreSQL (plain SQL in `db/init/`, no ORM)
- Leaflet + Geocodio (or seed ZIP fallback when `GEOCODIO_API_KEY` is unset)
- npm

---

## Trust and data policy

Ranked pricing trust order:

1. Official/public API prices when strongly store-matched (Kroger production API).
2. Unexpired weekly-ad observations in Postgres.
3. Website-scraped sale data (lower trust labels).
4. Cached, stale, or sparse data — **directional** only.
5. Fixture/rehearsal data — **CI and automated tests only**, never daily owner workflow or live pricing claims.

Expired sale rows stay in `price_observations` as history; unchanged sales with extended end dates refresh `valid_through` instead of duplicating rows.

**Kroger:** set `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET`, `KROGER_API_ENV=production`; verify with `npm run probe:kroger-api`. Certification API omits store-specific prices.

**Analytics:** first-party, off by default; rejects coordinates, prices, meal titles, and free text. A 5-digit ZIP is stored only for map-only and area-interest events when the shopper typed one. Optional Cloudflare Web Analytics (`YUM4LESS_CF_WEB_ANALYTICS_TOKEN`) adds Cloudflare's beacon when set; leave it unset to use Cloudflare's automatic setup instead, or to add no third-party script. **Feedback:** `/feedback` when `YUM4LESS_FEEDBACK_ENABLED=1`, including a missing-store request from the store list — see [`docs/feedback-path.md`](docs/feedback-path.md). **FAQ / Terms:** `/faq` and `/terms`. **Owner console:** `/owner` (admin key; Ingredient review, Markets Check/Activate plus a zoomable coverage-area map, Coverage search that lists tracked banners then stores, Analytics scoreboard, feedback). Operator ZIP steps → [`docs/owner-zip-intake.md`](docs/owner-zip-intake.md).

**Semgrep:** CI runs `semgrep ci` when the GitHub repository secret `SEMGREP_APP_TOKEN` is set (Settings → Secrets → Actions). When that secret is missing, the same job runs `semgrep scan` with the open-source `p/default` ruleset and fails if the scan does not run or reports a finding. Local Cursor hooks use the optional `semgrep` CLI — not the same token. Lint, unit tests, build, integration, and E2E remain merge gates.

---

## Environment

Copy `.env.example` → `.env.local`. Key variables:

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres (`postgresql://postgres:postgres@localhost:5433/yum4less_dev`) |
| `GEOCODIO_API_KEY` | Live ZIP geocoding (continental US); omit for seed ZIP fallback |
| `KROGER_*` | Kroger OAuth + store/pricing API |
| `YUM4LESS_KROGER_LOCATION_SEARCH_LIMIT` | Kroger Location API store search cap for map-catalog ingest (default 25, max 50) |
| `YUM4LESS_INGEST_ZIPS` | Optional debug overlay of comma-separated ZIPs for scheduled ingest. If unset, cron reads `active_markets`. |
| `YUM4LESS_ENABLE_API_DB_WRITES` | Local dev only — allow public API Postgres writes (**never in production**) |
| `TRUST_PROXY_HEADERS` | `=1` only behind a trusted reverse proxy |
| `YUM4LESS_TRUSTED_PROXY_HOPS` | How many proxies append to `X-Forwarded-For`. `1` uses the last entry |
| `YUM4LESS_CLIENT_IP_HEADER` | Optional single trusted header used instead of the hop list |
| `NEXT_PUBLIC_YUM4LESS_ANALYTICS` + `YUM4LESS_ENABLE_ANALYTICS` | Both required to record events |
| `YUM4LESS_PRICED_AREA_LABEL` | Optional place phrase in the first-step coverage sentence. Unset says “a limited area” |
| `YUM4LESS_CF_WEB_ANALYTICS_TOKEN` | Optional public Cloudflare Web Analytics token. Unset adds no beacon script |
| `YUM4LESS_AREA_INTEREST_MAX_PER_MINUTE` | Cap for the ZIP waitlist route. Unset is 6 |
| `YUM4LESS_FEEDBACK_ENABLED` | Enable `/feedback` (`db/init/007_customer_feedback.sql`; `038` for missing-store requests) |
| `YUM4LESS_PUBLIX_MERGE_SECTION_CARDS` | Publix section cards join the stored page. Unset is on. `0` keeps only the final page |
| `YUM4LESS_PUBLIX_HARVEST_MIN_SHARE` | Thin when saved Publix cards are under this share of the largest section page (default 0.5) |
| `YUM4LESS_PUBLIX_FEED_MIN_SHARE` | Thin when saved cards are under this share of a non-empty savings feed (default 0.25) |
| `YUM4LESS_MORNING_DROP_ALERT_SHARE` | Morning note flags a shopper-row or matched-ingredient drop larger than this share (default 0.30) |

Full list and ingest flags → `.env.example`.

---

## Commands

| Command | Purpose |
|---------|---------|
| `npm run setup:local` | First-run: `.env.local`, `db:up`, SNAP auto-ensure when enabled, live scheduled ingest when keys set |
| `npm run compose:up` / `compose:down` / `compose:logs` | Production-like **app + db** via Docker Compose (loopback `3000` + `5433`) |
| `npm run dev` | Host-side hot-reload server (Postgres via `db:up`; auto-ensures SNAP when enabled) |
| `npm run ensure:snap-context` | Idempotent SNAP load — skips when rows exist; use `--force` to re-ingest |
| `npm run dev:clean` | Clear `.next` then dev (after build/webpack glitches) |
| `npm run build` / `npm run start` | Host-side production build / serve (prefer Compose `app` for containerized stack) |
| `npm run lint` | ESLint |
| `npm test` | Unit tests (mocked DB) |
| `npm run test:integration` | Postgres integration tests (starts Docker if needed) |
| `npm run test:integration:reset` | Recreate DB volume, then integration tests |
| `npm run test:all` | Unit + integration |
| `npm run test:e2e` / `npm run test:e2e:ci` | Playwright browser suite — CI uses port **3100**; see [`e2e/README.md`](e2e/README.md) |
| `npm run db:up` / `db:down` / `db:reset` / `db:logs` | Postgres **only** on host port **5433** (Compose `db` service) |
| `npm run db:migrate` | Apply missing `db/init` files (including `025` markets + ZIP cache and `026` chain registry + Coverage) |
| `npm run markets:activate -- <ZIP>` | CLI backup: insert/activate one ingest market in Postgres (same as `/owner` Markets) |
| `npm run db:backup` / `db:restore` / `db:backup-restore-drill` | Logical `pg_dump`/`psql` backup + disposable restore drill (see [`docs/homelab-deploy.md`](docs/homelab-deploy.md) §4.4) |
| `npm run ingest:weekly-ads:fixture` | **CI/rehearsal only** — deterministic weekly ads → Postgres |
| `npm run ingest:weekly-ads` | Live weekly-ad fetch (HTTP + browser fallback) |
| `npm run ingest:weekly-ads:browser` | Force Playwright browser fetch |
| `npm run sync:provider-prices` | Sync official provider prices into `price_observations` |
| `npm run ingest:map-catalog` | **Cron primary** — OSM Overpass + Kroger-family Location API + nearest OSM Aldi + Publix locator context → Postgres `stores` rows; complements search-time ephemeral OSM merge |
| `npm run ingest:map-catalog:fixture` | Deterministic OSM-style map catalog for CI/rehearsal (ZIP 23111; skips live Kroger/Publix locators) |
| `npm run ingest:weekly-ads:scheduled` | **Daily cron wrapper** — map catalog → weekly-ad ingest (live matching vs Postgres `ingredients`; unmatched lines skip / auto-create / `/owner` review) → provider sync → TheMealDB import |
| `npm run ingest:weekly-ads:scheduled:fixture` | Rehearsal cron path (CI/tests — fixture weekly ads only) |
| `npm run owner:reject-pending-junk-reviews` | One-shot: reject pending `/owner` flyer lines that match current junk heuristics (`yum4less_dev`; not a public API) |
| `npm run owner:resolve-pending-reviews` | Dry-run leftover `/owner` grocery Yes/No plans against the live catalog. Pass `-- --apply` to write (same path as `/owner` **Clear obvious**). Obvious merch (mower, dresser, soundbar) → No; short dinner names (apples, chicken breast) → Yes. Live ingest files the same way. Does not claim more dinners. |
| `npm run probe:kroger-api` | Kroger OAuth + store pricing probe (owner-only, not CI) |
| `npm run probe:publix-api` | Publix store-locator probe (owner-only, not CI) |
| `npm run probe:kroger-live-scrape` | Kroger weekly-ad live scrape probe |
| `npm run probe:publix-live-scrape` | Publix weekly-ad live scrape probe |
| `npm run probe:walmart-live-scrape` | Walmart weekly-ad live scrape probe |
| `npm run probe:publix-live-ingest` | Publix live ingest rehearsal probe |

Live ingest chain-by-chain baseline → [`PROJECT_CONTINUITY.md` → Live weekly-ad baseline](PROJECT_CONTINUITY.md#live-weekly-ad-baseline-last-measured-2026-05-zip-23111).

### Daily pricing refresh (24-hour cache)

Public `/api/market-search` and `/api/recommendations` reads are **cache-only for ranked prices**: meal totals come from Postgres rows observed within the last **24 hours**. User searches do **not** call live Kroger pricing APIs or write new price rows. **Map pins** merge ingested Postgres stores, cached provider discovery, and (when pins within radius are sparse) ephemeral OpenStreetMap context via Overpass — merged in memory only unless you run ingest scripts.

Schedule one daily ingest on your host (homelab cron, Task Scheduler, etc.). Cron visits **`active_markets`** (status `active`). You can still set `YUM4LESS_INGEST_ZIPS` as a **debug overlay** for one run; if overlay and table are both empty, ingest fails closed. ZIP `23111` is a CI/E2E test geography only, not an app or cron default. TrueNAS already has `025`; activate a market from `/owner` **Markets** (or `npm run markets:activate -- 23220`) before dropping the overlay. Repeatable operator steps → [`docs/owner-zip-intake.md`](docs/owner-zip-intake.md).

**Homelab/Linux step-by-step:** [`docs/homelab-deploy.md`](docs/homelab-deploy.md) — TrueNAS ingest container (§10), Watchtower (§11), host cron fallback (§3), freshness SQL (§4).

```bash
# Example: markets are usually set in .env.local, not inline
npm run ingest:weekly-ads:scheduled
```

That wrapper runs **map-catalog → weekly-ad ingest → SNAP ensure → `sync:provider-prices` → `ingest:themealdb:from-sales`** (after env guard + `ensure-test-db`). CI/rehearsal only: `npm run ingest:weekly-ads:scheduled:fixture`.

---

## Security (local beta)

May 2026 audit: no classic SQL injection / IDOR / BOLA; parameterized SQL throughout.

| Control | Summary |
|---------|---------|
| Read-only public APIs | No Postgres writes from `/api/recommendations` or `/api/market-search` unless `YUM4LESS_ENABLE_API_DB_WRITES=1` (blocked when `NODE_ENV=production`) |
| Response sanitization | Internal store/snapshot IDs stripped from public JSON |
| Shopping-route limits | Max 8 stops; bounded coordinates and labels |
| Geographic scope | Continental US bounds (`us-service-area.ts`) |
| Rate limiting | In-memory per-process. `TRUST_PROXY_HEADERS=1` plus `YUM4LESS_TRUSTED_PROXY_HOPS` (or `YUM4LESS_CLIENT_IP_HEADER`). Without the hop count or header, every caller shares `unknown`. Add a shared counter before multi-instance |

**Dependency monitoring:** `next` is pinned at 15.5.29. `npm audit` on this lockfile reports no advisories. Do **not** run `npm audit fix --force`. `overrides` pin `sharp` to `0.35.5` and `source-map-js` to `1.2.2`. CI `npm run audit:high` fails any high or critical advisory. `GHSA-fc5q-39xc-vjpf` (picomatch) is no longer reported, so the time-boxed exception is gone.
| Security headers | X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy |
| Analytics gate | Disabled by default; allowlisted, privacy-safe events only |

### Production deployment safety

| Setting | Local | Hosted |
|---------|-------|--------|
| `YUM4LESS_ENABLE_API_DB_WRITES` | Unset (opt-in for debug only) | **Never set** |
| `TRUST_PROXY_HEADERS` | Unset unless testing proxy | `=1` only with trusted reverse proxy |
| `YUM4LESS_TRUSTED_PROXY_HOPS` | Unset | Whole number of proxies. `1` for one proxy that appends the caller |
| Rate limits | Fine for single process | Add edge/Redis limits before multi-instance |
| Postgres writes | Fixture/live ingest scripts | Schedule ingest; HTTP routes stay read-only |

Homelab scheduled-ingest wiring: [`docs/homelab-deploy.md`](docs/homelab-deploy.md). Full app TLS/reverse-proxy detail remains host-specific ([`PROJECT_CONTINUITY.md`](PROJECT_CONTINUITY.md)).

---

## Troubleshooting

### Port 3000 in use (Windows)

Port **3000** is the default; another process (or a second dev server) may already be listening. Either free the port or use a different one:

```powershell
netstat -ano | findstr :3000
taskkill /PID <PID> /F
npm run dev
```

**Or keep the other process and use another port:**

```powershell
npm run dev -- -p 3001
```

Open [http://localhost:3001](http://localhost:3001). For Playwright or Playwright MCP against that server:

```powershell
$env:PORT = "3001"
$env:PLAYWRIGHT_SKIP_WEBSERVER = "1"
$env:PLAYWRIGHT_BASE_URL = "http://127.0.0.1:3001"
npm run test:e2e
```

CI E2E uses port **3100** via `PLAYWRIGHT_FORCE_NEW_SERVER=1` (`npm run test:e2e:ci`) — no conflict with a local dev server on 3000. The committed suite covers happy-path ranking, geolocation-first Settings, multi-store selection, Tier C (mocked), API error panels, market pass-through, navigation/theme, and H11/H12 error surfaces (`e2e/README.md`).

### Missing provider snapshot tables

If errors mention `provider_store_search_snapshots` or `provider_product_pricing_snapshots`, the Docker volume may predate `db/init/003`–`004`:

```bash
npm run db:reset
```

Back up any local ingest rows you care about first — reset wipes the volume.

### Integration tests and Docker

Integration tests use port **5433** and run `db:up` when needed. Force a fresh volume: `npm run test:integration:reset`. Local stale-seed reset is not automatic unless you pass `--reset`, set `YUM4LESS_TEST_DB_RESET=1`, or `YUM4LESS_ALLOW_DB_RESET=1`.

### Cursor agents and MCP

Agent checklists, Playwright MCP flow, and MCP setup → [`AGENTS.md`](AGENTS.md). Copy `.cursor/mcp.json.example` → `.cursor/mcp.json` locally; never commit tokens. **Bright Data** may appear in local MCP config; **usage is paused** (2026-09-15) — see `AGENTS.md` / Decision log. Free Flipp + existing scrapers/APIs remain the coverage path.

---

## Recipe sources

- **Rankings:** TheMealDB imports with a full recipe page (scheduled ingest — cache-first, not live on every search). Short internal-library writeups are not ranked.
- **Research only:** Spoonacular / Edamam — not in shopper UI.

---

## Development status

Runnable **beta v1** on TrueNAS with daily ingest path + Postgres — **public HTTPS live** at `https://yum4less.com` (Cloudflare Tunnel). Unattended 3am cron and backup drill **closed**. `23220` first ingest **closed** 2026-09-01. Local `yum4less_dev` market roster → [`PROJECT_CONTINUITY.md`](PROJECT_CONTINUITY.md) Resume (18 Richmond ZIPs, 2026-10-06). **Redesign slices 1–5 + D1–D7** shipped; **cross-device Saved** still deferred; cuisine chips (R11) **shipped** 2026-09-15.

Verification snapshot (test counts, CI link) → [`PROJECT_CONTINUITY.md` → Appendix](PROJECT_CONTINUITY.md#appendix).

Roadmap, redesign detail, deferred backlog, and decision log → same file (do not duplicate here).
