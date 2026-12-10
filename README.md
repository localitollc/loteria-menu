# Lotería! — Intelligent Digital Menu Board

A self-hosted TV menu for **Lotería** (113 W Innes St, Salisbury NC) that uses **Square as the single source of truth** and acts as a salesperson: it shows data-driven badges, pairings and combos, keeps sold-out items off the featured spots, and updates itself when you change things in Square.

- **TV display:** `http://YOUR-SERVER:3000/display` (full screen, 16:9, 1080p & 4K, English + Spanish)
- **Dashboard:** `http://YOUR-SERVER:3000/admin` (password protected, works on your phone)
- **Cost:** no subscriptions and no paid AI. Node.js + SQLite, runs on a ~$60 mini PC / Raspberry Pi at the restaurant or a ~$5/month server.
- **Safe by default:** read-only toward Square. Nothing in Square changes unless you turn on writes in two places **and** confirm each change.

---

## 1. Quick start (demo — no Square needed)

Needs **Node.js 20 or newer** (https://nodejs.org).

```bash
cd loteria-menu
npm install
cp .env.example .env          # set ADMIN_PASSWORD
DEMO_MODE=true npm start      # Windows PowerShell: $env:DEMO_MODE="true"; npm start
```

Open http://localhost:3000/display and http://localhost:3000/admin.

> If `npm install` fails on `better-sqlite3`, your machine needs build tools for that one package: Raspberry Pi/Linux `sudo apt install build-essential python3`; Windows: tick "Tools for Native Modules" in the Node.js installer; Mac: `xcode-select --install`.
The demo uses a **snapshot of your real Lotería catalog** (items, prices, photos, modifiers as of 9 Dec 2026) with **randomly generated sample sales**. Birria is marked available in the demo; ACP stays sold out to show sold-out handling. To reset the demo: `npm run reset-demo`.

## 2. Connect your real Square account

1. Go to https://developer.squareup.com → **Applications** → create an app (e.g. "Lotería Menu").
2. Open the app → **Credentials** → switch to **Production** → copy the **Access token**.
3. In `.env` set `SQUARE_ACCESS_TOKEN=...`, leave `SQUARE_LOCATION_ID=LDTV8P9KWC6VG`, `DEMO_MODE=false`, `SQUARE_ALLOW_WRITES=false`.
4. `npm start`. On first start it pulls the Lotería catalog and the last 180 days of Lotería orders (J-Mart items and orders are ignored), then calculates recommendations.

> A personal access token can technically do anything in your Square account; this app blocks every write in code (see `server/square/client.js`). If you prefer a token that *cannot* write at all, create an OAuth token with only `ITEMS_READ`, `ORDERS_READ`, `INVENTORY_READ` and `MERCHANT_PROFILE_READ`.

### How updates reach the TV
| Change in Square | How the app notices | TV shows it |
|---|---|---|
| Price, new item, sold out, meat sold out | Webhook (instant) **or** a 1-object "anything changed?" check every 5 min | at the next slide change (≈15 s) via a live push |
| New sales | Webhook or every 15 min | badges & combos recalculated automatically |

**Webhooks (optional, for instant updates):** they need a public HTTPS address. The free way is a **Cloudflare Tunnel** pointed at port 3000. Then in the Square Developer Dashboard → **Webhooks** → add `https://YOUR-DOMAIN/webhooks/square` with events `catalog.version.updated`, `inventory.count.updated`, `order.created`, `order.updated`, `location.updated`, and copy the **Signature key** into `SQUARE_WEBHOOK_SIGNATURE_KEY` and the URL base into `PUBLIC_BASE_URL`. Without webhooks everything still works through polling.

## 3. Put it on the TV

Any device with a modern browser works. Open `http://SERVER-IP:3000/display` and go full screen.

- **Best (and cheapest long-term): a small PC or Raspberry Pi 4/5 behind the TV** running both the server and the browser:
  ```bash
  sudo cp deploy/loteria-menu.service /etc/systemd/system/   # edit User/WorkingDirectory first
  sudo systemctl enable --now loteria-menu
  ./deploy/kiosk.sh            # add to desktop autostart: opens Chromium full screen, no screen blanking
  ```
  Because the server is in the restaurant, the menu keeps working even when the internet is down.
- **Fire TV / Google TV / smart-TV browser:** open the display URL, add it as a bookmark, use full screen. (Run the server on a PC in the restaurant or a cheap cloud server.)
- **Several TVs:** Dashboard → **TV screens** → add a screen (e.g. key `drinks`), choose its categories / language / slides, then open `/display?screen=drinks` on that TV.

The TV page needs no one to touch it: it scales to any 16:9 screen, reconnects by itself, caches the last menu and photos (service worker + local storage), keeps showing them while offline (a small orange dot in the footer is the only sign), reports a heartbeat to the dashboard, and reloads itself nightly at 3:30 am.

## 3b. Background music

Dashboard → **Music**: upload MP3/M4A files, then the TV page plays them through the TV speakers on a schedule (by default Lotería's opening hours from Square), with a lower "busy-time" volume during the lunch rush. Play / pause / skip / volume work from your phone. Each TV screen can have music on or off (TV screens tab). If the box's browser blocks autoplay, the TV shows "Press OK on the remote to start the music"; in Fully Kiosk turn on **Web Content Settings → Autoplay Videos** to avoid that.
Only upload music you're licensed to play in a business (your files + ASCAP/BMI/SESAC/GMR licenses, or music sold with business performance rights).

## 3c. Themes & seasons

Dashboard → **Settings → Themes & seasons**. Built-in themes: Classic, Valentine's, Easter (moves with the date of Easter), Summer, Fiestas Patrias, Hispanic Heritage Month, Halloween, Día de Muertos, Fall and Navidad, each with its own colors, papel picado and animations (snow + Santa + Reyes Magos, marigold petals, hearts, leaves, bats, confetti). The **season calendar** switches them automatically; edit dates or lock one theme. **Download pack** gives any theme as a zip (theme.json + README); edit colors, add your own images or animated GIFs, zip it and **Upload theme pack**. Packs contain only settings and images, never code.

## 4. Hosting options

| Option | Monthly cost | Notes |
|---|---|---|
| Mini PC / Raspberry Pi at the restaurant | $0 | Works offline; use a free Cloudflare Tunnel for remote dashboard access and webhooks |
| **Railway** (easiest online) | ≈ $5 | Deploy from GitHub; `railway.json` is included. Add a **Volume mounted at `/data`**, set `DATA_DIR=/data`, `SECURE_COOKIES=true` and your other `.env` values as Variables, then *Generate Domain*. See SETUP-GUIDE in the docs. |
| Small VPS (any provider) | ≈ $4–6 | `docker build -t loteria-menu . && docker run -d -p 3000:3000 -v loteria-data:/data --env-file .env loteria-menu`; put HTTPS in front (Caddy / Cloudflare) and set `SECURE_COOKIES=true` |

Back up the `data/` folder (one SQLite file + photos) occasionally — that's everything.

## 5. What the dashboard does

| Tab | Purpose |
|---|---|
| **Overview** | Last successful Square sync (turns red + "STALE" if Square can't be reached), screens online, average order, drink/side attach rates, ranked "ways to raise order value" with $/week estimates, activity log, **Sync now** |
| **Preview** | Live view of any TV screen |
| **Menu & photos** | Hide/feature items, Spanish names & descriptions, upload/replace photos, category order & visibility, "treat as sold out when Birria is sold out" dependencies |
| **Combos** | Data-driven suggestions with evidence, normal price (from Square), suggested price, margin, est. weekly profit. Approve (edit price/name), reject, create your own. "Create in Square" only when writes are enabled |
| **Promotions** | Slides / specials / events / featured items with date range, days, time window, linked items (auto-hidden when they sell out), per-screen targeting; toggle Square discounts onto the TV |
| **Pricing** | Recommended increases/decreases, quantity-pricing ideas, high-margin items to promote, low performers. Approve/dismiss; apply to Square only with writes on + confirmation |
| **Sales** | Share of orders by item, 12-week trend sparklines, day×hour heatmap, bought-together table, average order by channel, and the exact reason each badge was given |
| **Costs** | Optional cost per item, or ingredients + recipes; drives margins everywhere |
| **TV screens** | Add/manage TVs, per-screen language/categories/slides, last seen |
| **Settings** | Language (EN / ES / both / alternate), sold-out mode (badge or hide), slide timing, transitions, density, colors, fonts, logo, papel picado, footer, lunch/dinner hours, J-Mart slide, recommendation rules, Square write switch, password, old-item-name mapping |

## 6. How the "intelligence" works (plain statistics, no AI fees)

All of it is in `server/analytics/`, computed locally from your Square orders.

- **Product families.** Your catalog was restructured in Nov 2026 ("Tacos – Orden de Tacos (4)" → "4 Tacos"). Sales are grouped by family (taco, quesabirria, mulita…) and pack size so older history still counts. Mappings can be corrected in Settings → *Old item names*.
- **Badges** (each stores its evidence, visible in Sales):
  - *Most Popular* — #1 main dish in the last 7 days. *Customer Favorite* — top 3 mains over 90 days.
  - *Trending* — share of orders up ≥25% (last 7 days vs. prior 28) with ≥8 recent orders. *Trending Today* — today's share ≥1.3× the same weekday's normal share (≥10 orders today).
  - *Most Popular Drink / Side* — top drink and side. *Perfect Pairing* — drink/side bought with a main more often than chance (lift ≥1.1).
  - *Lunch / Dinner Favorite* — item that over-indexes in that daypart; shown only during those hours.
  - Sold-out items lose all badges. Your *Feature on TV* picks always show (Chef's Pick).
- **Combos.** Market-basket analysis (support, confidence, lift) on every order, plus your five ideas (4 tacos + Jarrito, 4 quesabirrias + soda, birria ramen + esquite, torta + agua fresca, tamales + drink) scored the same way. For each, the app tests prices from full price down to your max discount (default 10%) and picks the one with the best **estimated extra profit**:
  `Δprofit per order = (c+u)(p−cost) − c(normal−cost) − u(priceA−costA)` where *c* = customers already buying both, *u* = assumed extra attach rate. Prices below your minimum margin are never suggested. Often the answer is **full price** — shown as a "Perfect Pairing" — because a discount mostly goes to people who already buy both.
- **Pricing.** Margin-below-target increases (needs costs), small test increases on steady top sellers, reductions for declining dishes, quantity breaks where every pack size costs the same per piece (true today for tacos, mulitas and quesabirrias), high-margin items to feature, low performers.

## 7. Security

- Square token, costs and sales live only on the server. The TV endpoint (`/api/display/:screen`) returns menu content only — a test checks it contains no costs, revenue or evidence.
- No customer names, phones, emails or notes are stored (DoorDash orders include those in Square; they are dropped on import).
- Dashboard: scrypt-hashed password, HMAC-signed HttpOnly SameSite=Strict cookie, login rate limiting, CSRF header check, CSP headers, image uploads validated by file signature (no SVG).
- Webhooks: HMAC-SHA256 signature verified, events de-duplicated, J-Mart events ignored.
- **Read-only start.** Writes require `SQUARE_ALLOW_WRITES=true` **and** the dashboard switch **and** a confirmation for each change; each write re-reads the live object first, changes only Lotería's price (adds a location override if the item is shared with J-Mart), reads it back and is recorded in the audit log.

## 8. Testing

```bash
npm test
```
Covers: family/pack parsing, Lotería-only filtering, location price overrides & sold-out flags, data-driven labels/combos, the public payload containing no private data, sold-out hide/badge behaviour and combo suppression, admin authentication + CSRF, the read-only Square guard, webhook signatures, and the absence of customer fields.

Manual checks: open `/display?slide=2&hold=1` to freeze on a slide; mark an item sold out in Square and watch it drop to "Sold Out" within a slide change; pull the network cable and confirm the TV keeps going.

## 9. Project layout & database

```
server/
  index.js            app bootstrap, security headers, routes
  config.js           .env loading           settings.js   dashboard settings (defaults for Lotería)
  db.js               SQLite schema          auth.js       admin sessions
  scheduler.js        polling, debounced webhook syncs, hourly recalculation
  square/client.js    REST client + read-only guard     square/sync.js  catalog + orders import
  square/webhooks.js  signature check                    square/writes.js  the ONLY code that can write to Square
  analytics/          normalize, engine (stats), labels, combos, pricing, costs
  menu/builder.js     builds the public TV payload       i18n.js  Spanish text for your menu
  routes/public.js    TV API, live push (SSE), heartbeat, photos
  routes/admin.js     dashboard API
  demo/               catalog snapshot + sample-sales generator
public/               display.html/js/css, admin.html/js/css, sw.js (offline), fonts
test/run.test.js      automated tests
deploy/               systemd service, kiosk launcher
```

Main tables (`server/db.js`): `items`, `variations`, `categories`, `modifier_lists`, `modifiers`, `images` (Lotería catalog snapshot) · `orders`, `order_lines` (sales, no PII) · `family_aliases` · `costs`, `ingredients`, `recipe_lines` · `item_overrides`, `category_overrides` · `labels`, `combos`, `price_recommendations`, `analytics_cache` · `promotions`, `screens` · `settings`, `meta`, `sync_log`, `audit_log`, `webhook_events`.

**Extending:** every table that holds Square data carries the location, screens are independent records, and slide types are plain objects in `menu/builder.js` — a new location means a new `SQUARE_LOCATION_ID` instance (or adding a location column filter), a new slide type means one builder function and one render function in `display.js`.
