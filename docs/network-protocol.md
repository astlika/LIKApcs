# LIKApcs — Local network protocol

Everything runs over one TCP port on the server (default **4700**, `LIKAPCS_PORT`):

| Channel     | Path                 | Used by | Auth                                 |
| ----------- | -------------------- | ------- | ------------------------------------ |
| HTTP API v1 | `/api/v1/...`        | Admin   | `Authorization: Bearer <token>`      |
| HTTP API v1 | `/api/v1/client/...` | Client  | registration secret (rate-limited)   |
| WebSocket   | `/ws/admin`          | Admin   | `admin.hello` with the user token    |
| WebSocket   | `/ws/client`         | Client  | `client.hello` with the device token |

Transport is plain HTTP/WS on the LAN by default; set `LIKAPCS_TLS_CERT_FILE/KEY_FILE` for HTTPS/WSS
on untrusted networks. Tokens are never logged. Message bodies are JSON; all times are ISO-8601 UTC;
all money is integer cents.

The authoritative definitions live in `packages/shared/src/dto.ts` (HTTP) and
`packages/shared/src/protocol.ts` (WebSocket). Both apps import them, so a protocol change is a
compile error in every component that has not been updated.

## 1. Conventions

- **Success**: JSON body; `201` on create; `204` on actions without a body.
- **Lists**: `{ "items": [...], "page": 1, "pageSize": 25, "total": 123 }`.
- **Errors**: `{ "error": { "code": "validation_error", "message": "…", "details": [...] } }`.
  Codes used: `validation_error` (400, `details` = `[ { path, message } ]`), `unauthorized` (401),
  `forbidden` (403), `not_found` (404), `conflict` (409), `account_locked` (423, `details.lockedUntil`),
  `rate_limited` (429), `internal_error` (500).
- **Versioning**: path prefix `/api/v1`. `GET /system/health` returns server, schema and protocol
  versions; a client checks `isCompatibleWithServer()` (same major, its minor ≤ server minor).

## 2. HTTP API v1 (Phase 1 surface)

### System

| Method | Path                                 | Auth / permission                       | Notes                                                                                                                                                                         |
| ------ | ------------------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/system/health`                     | public                                  | `{status, version, schemaVersion, database, time, installationId, name}` — also the probe a client PC runs before it saves a server address                                   |
| GET    | `/system/network`                    | `devices.manage`                        | `{port, discoveryPort, discoveryEnabled, addresses[], installationId}` — what Admin shows in “Connect a PC” (addresses ranked: physical/private first, virtual adapters last) |
| GET    | `/system/setup-status`               | public                                  | `{needsSetup, businessName, defaultLanguage}`                                                                                                                                 |
| POST   | `/system/setup`                      | public, **only while zero users exist** | `{businessName, language, owner:{fullName, username, password}}` → `201 LoginResponse`                                                                                        |
| GET    | `/system/info`                       | authenticated                           | versions, uptime, DB latency, connection counts                                                                                                                               |
| GET    | `/dashboard/summary?date=YYYY-MM-DD` | `dashboard.view`                        | `DashboardSummary` (see architecture › financial definitions)                                                                                                                 |

### Auth

| Method | Path                    | Notes                                                                                                                                                                                                                                                          |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/auth/login`           | `{username, password, rememberMe?}` → `{token, expiresAt, user}`; rate-limited; lockout after N failures. `rememberMe: true` ("Stay signed in on this PC") → lifetime `LIKAPCS_REMEMBER_DAYS` (default 30 d) instead of `LIKAPCS_SESSION_HOURS` (default 12 h) |
| POST   | `/auth/logout`          | revokes the current token                                                                                                                                                                                                                                      |
| GET    | `/auth/me`              | current user + effective permissions                                                                                                                                                                                                                           |
| POST   | `/auth/change-password` | `{currentPassword, newPassword}`; clears `mustChangePassword`; revokes other sessions                                                                                                                                                                          |

### Users & roles (`users.view` / `users.manage`)

`GET /users?page&pageSize&search&includeInactive`, `GET /users/:id`, `POST /users`, `PATCH /users/:id`
(fullName, email, phone, roles, isActive), `POST /users/:id/reset-password`
(`{newPassword, mustChangePassword}`), `GET /roles` (code, name, rank, permissions[]),
`GET /permissions` (code, category, description), `PUT /roles/:id/permissions` (`{permissions: string[]}`,
`users.manage`) — full replacement of a role's permission set, audited as `role.permissions_update`.
Rank rule: an actor may only manage users with strictly lower privilege; owners may manage owners.
Role editing: the `owner` role is immutable (always every permission — it is the recovery path), an
actor may only edit roles of strictly lower power than their own and may only grant permissions they
hold themselves (no escalation). Permissions are resolved from the database on every request, so a
change applies to signed-in staff at once; Admin apps receive the `permissions.changed` event and
re-read `/auth/me`.

### Settings (`settings.view` / `settings.manage`)

`GET /settings/public` (public keys only, no auth), `GET /settings` (full map),
`PATCH /settings` (partial map; every key validated by the shared schema; audited with old → new).
Changing any `client.*` key (or `business.name`, `stations.client_welcome_message`,
`locale.default_language`, `locale.currency`) additionally pushes `server.display` to every connected
gaming PC (see §4).

### Stations & devices (`stations.view` / `stations.manage` / `devices.manage`)

| Method | Path                            | Notes                                                                                                                           |
| ------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/stations`                     | all stations with live `status`, `device`, `activeSession`; `?includeArchived=true` also returns archived ones (0.17.0)         |
| GET    | `/stations/:id`                 |                                                                                                                                 |
| GET    | `/stations/:id/connection-logs` | connect/disconnect events, newest first; `?limit=1–500` (default 100; the station dialog asks for 8 and "shows more" on demand) |
| POST   | `/stations`                     | `{number, name, zone?, notes?, isEnabled}`                                                                                      |
| PATCH  | `/stations/:id`                 | partial                                                                                                                         |
| DELETE | `/stations/:id`                 | `{reason}` mandatory (audit); `409` if the station has session history — archive it instead; revokes an approved device first   |
| POST   | `/stations/:id/archive`         | 0.17.0 · `{reason}` mandatory; hides the station, revokes its approved device so the PC can be paired again as new              |
| POST   | `/stations/:id/unarchive`       | 0.17.0 · puts the station back on the floor (`archived` → `null`)                                                               |
| GET    | `/devices?status=pending`       | registrations                                                                                                                   |
| POST   | `/devices/:id/approve`          | `{stationId}` — one approved device per station                                                                                 |
| POST   | `/devices/:id/reject`           |                                                                                                                                 |
| POST   | `/devices/:id/revoke`           | token invalidated, live socket closed with `4005 DEVICE_REVOKED`                                                                |
| POST   | `/devices/:id/reissue-token`    | for a reinstalled client that lost its token; the client re-polls with its secret                                               |
| POST   | `/stations/:id/command`         | staff command to the connected client PC — see _Staff commands_ below                                                           |
| POST   | `/devices/update-outdated`      | `devices.manage` — sends `update.apply` to every online client older than the server                                            |
| POST   | `/stations/:id/wake`            | `stations.power` — Wake-on-LAN magic packet for an **offline** PC — see _Wake-on-LAN_ below                                     |
| POST   | `/stations/wake-all`            | `stations.power` — same for every enabled, offline PC with a MAC on record                                                      |

#### Staff commands (`POST /stations/:id/command`)

Body: `{command: 'lock' | 'unlock' | 'power.restart' | 'power.shutdown' | 'update.apply' | 'wol.configure' | 'tasks.end'}`
or `{command: 'message.show', text (1–300), durationSeconds? (3–600, default 20)}`. Permissions:
`stations.control` for all of them, additionally `stations.power` for `power.*` and
`devices.manage` for `update.apply`. The call waits for the client's acknowledgement (15 s) and
returns `{commandId, command, ok, error?}`; `409 STATION_OFFLINE` when no client is connected.
Every call is audited as `station.command.<command>` (a refused/unanswered command is a warning).

`wol.configure` (0.7.0) makes the PC switch the Windows side of Wake-on-LAN on: _wake on magic
packet_ for every physical adapter and Fast startup off. The client acknowledges at once (the
command was accepted), does the work on a worker thread — it needs administrator rights, so a UAC
prompt may appear on the PC's screen — and then reports `client.event wol_configured {ok, message,
elevated}` (audited as `station.wol_configured`) followed by a fresh `hardware` event, which is
what updates the readiness badge in the Admin.

`tasks.end` (0.17.0) closes the programs the owner listed in the settings
(`stations.end_tasks_exes`) — the request body carries **no** list, the server sends its own
validated copy (`payload.exes`, bare `name.exe`, protected names impossible). The client acks at
once, runs `taskkill /IM <name> /F /T` per program on a worker thread and reports
`client.event tasks_ended {closed[], notRunning[], failed[{exe,error}], skipped[]}` (audited as
`station.tasks_ended`). The station keeps the outcome as `device.tasksEnded`
(`{at, status: pending|done|failed, closed, notRunning, failed, trigger: manual|auto}`) — that is
what the Admin's End Task button shows as pressed; it is released by the next `session.start`,
survives a reconnect and is forgotten on revoke. With `stations.end_tasks_auto` on (default off)
the server issues the same command by itself right after every session end, cancel and expiry.
`409 end_tasks_empty` when the list is empty.

#### Wake-on-LAN (`POST /stations/:id/wake`, `POST /stations/wake-all`)

The server — not the Admin — sends the classic magic packet (UDP, `FF×6 + MAC×16`, 102 bytes) so
it always leaves from inside the LAN: to the limited broadcast `255.255.255.255`, to the directed
broadcast of every IPv4 network the server is attached to and unicast to the PC's last known IP,
on ports 9 and 7, three times 150 ms apart. The MAC comes from the adapters the client reported in
`hardware.network` (`wakeReadiness()` in `@likapcs/shared` picks the adapter that carried the last
connection, else a wired one — Wi-Fi almost never wakes a PC).

- `POST /stations/:id/wake` → `200 {stationId, code, mac, targets[], warnings[]}`; `warnings` lists
  readiness problems the server knows about (`wol_off`, `fast_startup`, `wol_unknown`) — the packet
  is still sent, trying costs nothing. `409 STATION_ONLINE` when the PC is connected,
  `409 NO_MAC` when no adapter was ever reported (device of a 0.6.x client, or no device).
- `POST /stations/wake-all` → `200 {sent: [...same objects], skipped: [{stationId, code, reason:
'online' | 'no_mac' | 'no_device'}]}` — never fails as a whole.
- Audited as `station.wake` / `station.wake_all`. Whether the PC actually starts also depends on
  its BIOS/UEFI — see `docs/wake-on-lan.md`.
  Session commands (`session.*`) are never issued through this route — they are mirrored by the
  sessions service (below) so that the server state and the PC never disagree.

`unlock` (permission `stations.unlock`, also required for the Admin button) is a **maintenance
grant**, never a free session: the server records `maintenance_until/by` on the station, the station
status becomes `maintenance`, the PC receives `unlock {reason:'maintenance', until, byName}` and
locks again when the grant expires (`stations.maintenance_minutes`, default 15; a 5 s sweep sends
`lock {reason:'maintenance_expired'}`), when staff presses _Lock_ on the PC, when an Admin `lock` is
sent, or when a session starts. `StationSummary.maintenance` is `{until, byName} | null`. Audited as
`station.maintenance_unlock` / `station.maintenance_lock` / `station.maintenance_expired`.

### Pricing (`stations.view` to read, `pricing.manage` to write)

`GET/POST /pricing/rules`, `PATCH/DELETE /pricing/rules/:id`, `GET/POST /pricing/packages`,
`PATCH/DELETE /pricing/packages/:id`, `GET /pricing/packages?stationId=` (packages currently
available for that station). Deleting a rule/package that sessions already reference deactivates it.

### Gaming sessions (`stations.view` to read, `stations.control` to act)

| Route                          | Body                                                                                                     | Result                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `POST /sessions/quote`         | `{stationId, billingMode, packageId? \| minutes?}`                                                       | `{minutes, priceCents, rule, package, terms}`                                                            |
| `POST /sessions`               | quote fields + `customerName?, customerId?, notes?, clientRequestId?` + tenders                          | `201 {session, client, payment}` — prepaid is paid here                                                  |
| `POST /sessions/:id/pause`     | —                                                                                                        | `{session, client, payment: null}`                                                                       |
| `POST /sessions/:id/resume`    | —                                                                                                        | prepaid `endsAt` shifted by the paused time                                                              |
| `POST /sessions/:id/extend`    | `{packageId? \| minutes?, clientRequestId?}` + tenders (prepaid; end pay: no tenders, added to the bill) | new sale + receipt (end pay: bill grows)                                                                 |
| `POST /sessions/:id/end`       | `{discountCents?, stoppedSecondsAgo?, customerId?}` + tenders                                            | postpaid / end pay billed exactly once; `409` if already over; end pay without `payments` parks the bill |
| `POST /sessions/:id/collect`   | `{discountCents?, customerId?, notes?}` + tenders (end pay, ended, unpaid)                               | the parked bill paid exactly once; `409` running / cancelled / already paid                              |
| `POST /sessions/:id/cancel`    | `{reason}` (postpaid / end pay only)                                                                     | no charge                                                                                                |
| `GET /sessions`                | `?status&stationId&from&to&awaitingPayment&page&pageSize`                                                | `{items, total, page, pageSize}`                                                                         |
| `GET /sessions/:id`, `/events` | —                                                                                                        | summary / event timeline (incl. PC acks)                                                                 |
| `GET /sessions/:id/receipt`    | —                                                                                                        | `ReceiptData` of the session's bill (`404` if none)                                                      |

**Tenders.** A session bill is paid exactly like a POS sale: `payments: [{method, amountCents,
reference?, dueDate?}]` (1–5 entries; `cash`, `card`, `credit`). Cash above the total is change
(only the net cash reaches the drawer); `credit` is "pay later" and needs the session's customer
(`customerId` on start, or `customerId` sent with `/end` to attach one at checkout) — it opens a
`customer_debts` row exactly as a POS credit sale does, with the same `CREDIT_FORBIDDEN` /
`CREDIT_LIMIT` / blocked-customer refusals. The legacy single `paymentMethod` (default `cash`) is
still accepted and means one exact tender; when both are present `payments` wins. The response's
`payment` is `{saleId, receiptNo, totalCents, paidCents, changeCents, creditCents, dueDate}` or
`null` when nothing was billed (postpaid start, prepaid end, pause/resume).

**End Pay (0.14.0).** `billingMode: 'endpay'` reserves time like prepaid (`minutes` or
`packageId`, same quote) but takes no money at start: `payment` is `null`, the PC unlocks, and
`SessionSummary.currentPriceCents` is the amount that will be due (it grows with `/extend`, which
needs no tenders). When the time runs out the server locks the PC and fixes
`finalPriceCents = quotedPriceCents`; an early `/end` fixes it at the used time priced by the
frozen terms, **capped at the reservation**. `/end` with `payments` bills on the spot (like
postpaid, incl. `stoppedSecondsAgo` and `discountCents`); without `payments` the session is
`completed` with `awaitingPayment: true` and `billedAt: null` — it is listed by
`GET /sessions?awaitingPayment=true` and counted on the station (`StationSummary.awaitingPayment:
{count, amountCents}`) until `POST /sessions/:id/collect` records the sale (open PC orders "on
the bill" are settled on the same receipt; `discountCents` needs `pos.discount`; a full discount
waives the bill with a zero sale). Collecting is exactly once: a second call answers `409`. The
client's `billing` carries `dueCents` and the `stopped` event carries `{awaitingPayment, dueCents}`
for an unpaid end pay session. Audit: `session.collect`.

**Stopping the clock.** A postpaid `/end` may carry `stoppedSecondsAgo`: how many seconds before
the request the operator opened the checkout. The server bills up to that moment — the amount the
customer was told is the amount charged while the money is counted — but bounds it itself: never
before the start, ignored while the session is paused, and at most
`SESSION_STOP_CLOCK_GRACE_SECONDS` (10 minutes). It is a duration, not a timestamp, so Admin/Server
clock skew cannot move it.

**Pause (0.10.0).** `POST /sessions/:id/pause` by staff is mirrored to the PC as `session.pause
{sessionId, remainingSeconds, pausedBy, autoResumeAt}` and the PC **covers its screen** (the
customer cannot keep playing while the clock is stopped). `SessionSummary` carries `pausedBy`
(`staff` | `customer` | `grace`) and `autoResumeAt`. The customer may pause / resume from the PC
(`/client/session-pause`, `/client/session-resume` — settings `sessions.customer_pause`,
`sessions.customer_resume`); a customer pause ends by itself after `sessions.pause_max_minutes`
(0–240, default 15; `0` = no limit): the server's ticker resumes it **back-dated to the deadline**,
so its own delay never costs the customer time. The resume is mirrored as `session.resume
{sessionId, endsAt, billing, by: "staff" | "customer" | "auto"}`. The PC never resumes on its own —
a pause only ends with a server message. `GET /sessions/:id` / `StationSummary.activeSession` also
expose `openOrdersCount` / `openOrdersCents` (accepted "on the bill" orders, see _Orders_).

`client` in a mutation response is `{commandId, command, ok, error?}` for the command mirrored to
the PC, or `null` when no client is connected (the session still runs on the server and the PC
receives it in `server.welcome.session` when it reconnects). The server's 1-second ticker expires
prepaid sessions at `endsAt`, sends `message.show` warnings at `stations.expiry_warning_minutes`
and applies the grace pause after `stations.session_grace_seconds` offline.

#### Client updates

`POST /devices/update-outdated` returns `{outdated, sent, results: [{deviceId, stationId, ok, error?}]}`.
Independently of staff, the server pushes `update.apply` **5 seconds after a client connects** when
the client version is older than the server version and the `updates.client_policy` setting allows
it: `idle_only` (default — only while no session is running), `maintenance_window` (only inside
`updates.maintenance_window`, `HH:MM-HH:MM` server-local, may cross midnight) or `manual` (never).
The client answers with `client.event update_status {status: checking | none | installed | failed |
unavailable, version?, error?, trigger}` and relaunches itself after installing a signature-verified
update. The server turns these events into `update_history` rows (one row per attempt: `checking`
opens a `pending` run, later events update it; `none`/`unavailable` close it quietly) — see
"Updates" below.

### Catalogue & inventory (`products.view` to read, `products.manage` to write, `inventory.adjust` for stock)

| Route                                                                  | Notes                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET/POST /catalog/tax-categories`                                     | VAT classes (`rateBp`, `isDefault`). A product without a tax category uses the default class, or `tax.default_rate_bp` when none exists                                                                                                                                  |
| `GET/POST /catalog/categories`, `PATCH/DELETE /catalog/categories/:id` | `productCount` included; deleting leaves products uncategorised                                                                                                                                                                                                          |
| `GET /products`                                                        | `?q` (name/SKU/brand/barcode), `categoryId`, `lowStock`, `active=active\|inactive\|all`, `page`, `pageSize≤500` → `{items, total, page, pageSize}`. Every `ProductSummary` carries `promoPriceCents` (0.7.0): the price a live product ad charges right now, else `null` |
| `GET /products/lookup?code=`                                           | Scanner path: barcode first, then SKU → `{product, quantityMilli, matchedBy}` (`quantityMilli` is the pack size of a case barcode); `404` when unknown                                                                                                                   |
| `POST /products`                                                       | `sku` optional (generated `SKU-NNNNNN`), `barcodes[]`, `initialStockMilli` (recorded as an `initial` movement) → `201`                                                                                                                                                   |
| `GET/PATCH/DELETE /products/:id`                                       | `DELETE` → `{archived: true}` when the product was ever sold or moved (it is deactivated instead of removed), `{archived: false}` when it was really deleted                                                                                                             |
| `POST /products/:id/barcodes`, `DELETE …/:barcodeId`                   | barcodes are unique across all products                                                                                                                                                                                                                                  |
| `PUT /products/:id/image`                                              | `products.manage`; raw body with `content-type: image/png\|jpeg\|webp\|gif` (≤ 5 MB, format sniffed from the bytes). Replaces and deletes the previous file → `ProductSummary` with the new `imageUrl`                                                                   |
| `POST /products/:id/image/from-url`                                    | `{url}` — the **server** downloads the picture (http/https only, ≤ 5 MB, 10 s, private/loopback addresses refused) so the Admin never embeds third-party URLs                                                                                                            |
| `DELETE /products/:id/image`                                           | removes the file → `imageUrl: null`. Deleting a never-sold product also deletes its picture file                                                                                                                                                                         |
| `PUT /products/:id/image/thumb?of=<file>`                              | 0.37.0, `products.manage`; raw picture body (≤ 256 kB): the small copy (longest side 160 px) that tiles and lists show. `of`: file name of the picture it was made from; `409 IMAGE_CHANGED` if the product shows another one now → `ProductSummary`                     |
| `GET /catalog/product-thumbs/missing`                                  | 0.37.0, `products.manage` → `{items: [{id, image, imageUrl}]}`: pictures without a small copy (at most 500; animated GIFs get none). The Admin makes the copies                                                                                                          |
| `GET /files/products/:name`                                            | **public, no token** (POS tiles, future kiosk screens): immutable file names (`<24 hex>.<ext>`), `Cache-Control: public, max-age=31536000, immutable`. Files live in `<dataDir>/uploads/products` (`LIKAPCS_UPLOAD_DIR`) and are **not** part of database backups        |
| `POST /products/:id/stock`                                             | `{type: adjustment\|initial\|damaged\|expired\|missing\|stock_count, quantityMilliDelta \| newStockMilli, reason, unitCostCents?}`; `409 INSUFFICIENT_STOCK` if it would go negative and the product disallows that                                                      |
| `GET /inventory/movements`                                             | `?productId&type&from&to&page&pageSize` → ledger with `stockAfterMilli`                                                                                                                                                                                                  |

**Search (0.36.1).** `GET /products?q=` does not mind capitals or accents: the name, the SKU and
the brand are compared with accents taken off and in lower case on both sides ("caj", "çaj" and
"ÇAJ" find "Çaj"; "uje" finds "Ujë"), a barcode has to match whole. The database is created with
the C locale, where `lower()` and `ILIKE` fold A–Z only, so the folding is done with `translate()`
over a fixed table of accented Latin letters (`db/fold.ts`) — no collation is involved.

**Small copies of the pictures (0.37.0, migration 0063).** A product picture is up to 800 px (more
when it came from a link) and a tile shows it 48 px wide; decoding the full picture for every
tile was most of what opening the till cost on a slow PC. `ProductSummary.imageThumbUrl` (and
`imageThumbUrl` on an offer's items) is a copy 160 px on its longest side, or null while there
is none — show `imageUrl` then. The server has no picture library, so the Admin makes the copies
and sends them with `PUT /products/:id/image/thumb?of=<file>`: right after a picture is saved,
and in the background for the ones listed by `GET /catalog/product-thumbs/missing`. A copy
belongs to the picture named in `of`; setting or removing the picture drops it.

### Ads — customer-screen slideshow & promo prices (0.7.0; `products.view` to read, `products.manage` to change)

The owner curates what the locked gaming PCs show (Admin › Ads). `product` ads point at a product
(one ad per product) and may carry `promoPriceCents` (must stay below the regular price); `custom`
ads are free slides (`title`, `body`, own picture). Both have `badge`, `body` (also a text line
under a product's name since 0.7.1), `theme` (`midnight|ocean|sunset|forest|ruby|gold|mono`, null =
midnight), `durationSeconds` (3–120, null = the global `client.ads_interval_seconds`),
`startsAt`/`endsAt` (open ended when null), `enabled` and a manual order. **A live promo is the
price the POS charges**
(`ACTIVE_PROMO_SQL`: enabled, inside the window, below the regular price) — the server derives it in
`POST /sales` and session bills exactly as it does regular prices; the POS only sends product ids.
`state` tells why an ad is (not) on the screens: `live`, `disabled`, `scheduled`, `expired`,
`unavailable` (product archived — it comes back by itself when reactivated; **out of stock does not
hide an ad** since 0.7.1, `productInStock: false` only flags it in the Admin). Every change pushes
`server.display` to all connected PCs, which refetch `/client/ads`. Migration 0016 turned the 0.6.x
behaviour (every active product with a photo) into product ads, so screens did not change on upgrade.

| Route                                                           | Body / query                                                                                                         | Result                                                                                          |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /ads`                                                      | —                                                                                                                    | `{items: AdSummary[]}` in display order                                                         |
| `POST /ads`                                                     | `{kind, productId?, title?, body?, promoPriceCents?, badge?, theme?, durationSeconds?, startsAt?, endsAt?, enabled}` | `201 AdSummary`; `409 AD_EXISTS` (product already advertised), `400 PROMO_NOT_BELOW_PRICE`      |
| `GET/PATCH/DELETE /ads/:id`                                     | patch: everything but `kind`/`productId` (nullable fields clear)                                                     | `AdSummary` / `204`                                                                             |
| `PUT /ads/order`                                                | `{ids[]}` — listed ids first, the rest keep following                                                                | `{items}`                                                                                       |
| `POST /ads/products/all`                                        | `{onlyWithPhoto?: boolean}` (default false)                                                                          | `{created, items}` — one plain product ad per active product that had none                      |
| `POST /ads/products/bulk`                                       | `{productIds[]}` (≤ 500) — the Admin's catalogue browser                                                             | `{created, items}` — in the given order; already advertised / unknown / archived ids skipped    |
| `PUT /ads/:id/image`, `POST …/image/from-url`, `DELETE …/image` | custom slides; same store/limits as product pictures                                                                 | `AdSummary`                                                                                     |
| `PUT /ads/:id/video` (0.10.0)                                   | raw body `video/mp4` or `video/webm`, ≤ 80 MB (`AD_VIDEO_MAX_BYTES`); `415` for anything else                        | `AdSummary` with a server-relative `videoUrl` (`/api/v1/files/videos/…`, public)                |
| `POST /ads/:id/duplicate` (0.10.0)                              | —                                                                                                                    | `201 AdSummary` — a **disabled** copy; always a _custom_ slide (a product can have one ad only) |

**Ads v2 (0.10.0, migration 0020).** Every ad additionally has: `style` (`poster` | `hero` | `split`
| `banner`, null = the owner's default `client.ads_style`), `accent` (`#rrggbb` used for the CTA
line / price glow), `cta` (≤ 60 chars call-to-action line), `weight` (1–3: how many times the slide
comes round per rotation — never twice in a row), a **weekly schedule** `daysMask` (bit 0 = Monday …
bit 6 = Sunday, `127` = every day) with an optional daily window `timeFrom`/`timeTo` (`HH:MM`,
server-local, may pass midnight — `22:00 → 02:00`; both or neither), `stationIds` (empty = every
PC) and `videoUrl` (uploaded file or an `https://` link; shown instead of the picture). `state`
gains `off_hours` (outside the weekly window). `GET /client/ads` returns `{items, nextChangeAt}`
where `nextChangeAt` is the next instant the weekly schedule flips a slide on or off, so the PC
refetches exactly then without polling. `client.ads_shuffle` (random order, reshuffled only when
the list changes), `client.ads_promo_countdown` (the "ends in …" chip on promo / scheduled slides)
and the `menu` layout (price board: name … price, custom slides as separate pages) are owner
settings; see `ClientDisplayConfig.ads`.

**Albums (0.12.0, migration 0022, `ad_albums`).** A named group of slides with **its own look**:
`layout`, `grid`, `imageFit`, `caption`, `style`, `intervalSeconds` (3–120) and `shuffle` — every
field nullable, null = "as in Settings › Client screen" (the owner's default). The PCs play the
albums **one after another in `sortOrder`** — album 1 completely (all of its grid pages / slides),
then album 2, … — and start over; slides in no album play first, with the defaults. `enabled:
false` takes the whole album off the screens (its slides get `state: 'album_off'`); deleting an
album only ungroups its slides. Every ad carries `albumId` (nullable; also on `POST /ads`, `PATCH
/ads/:id`, `POST /ads/products/all|bulk`). `AdAlbumSummary` adds `adCount` / `liveCount`. All
album changes push `server.display` like any ad change.

| Route                    | Body / query                                                                               | Result                                              |
| ------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `GET /ads/albums`        | —                                                                                          | `{items: AdAlbumSummary[]}` in playback order       |
| `POST /ads/albums`       | `{name, layout?, grid?, imageFit?, caption?, style?, intervalSeconds?, shuffle?, enabled}` | `201 AdAlbumSummary` — new albums play last         |
| `PATCH /ads/albums/:id`  | any of the above (nullable fields clear = back to the default); `{}` → 400                 | `AdAlbumSummary`                                    |
| `DELETE /ads/albums/:id` | —                                                                                          | `204`; the slides stay (`albumId: null`)            |
| `PUT /ads/albums/order`  | `{ids[]}` — listed albums first, the rest keep following                                   | `{items: AdAlbumSummary[]}`                         |
| `PUT /ads/album`         | `{ids[], albumId}` — move slides into an album (`albumId: null` = out of any album)        | `{items: AdSummary[]}`; unknown slide / album → 404 |

### Sales / POS (`pos.sell`; `pos.discount`, `pos.suspend`, `pos.refund`, `pos.reprint` for the matching actions)

| Route                            | Body / query                                                                                                                                              | Result                                                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /sales`                    | `{items[{productId, quantityMilli, discountCents?}], discountCents?, payments[{method, amountCents, reference?}], customerId?, notes?, clientRequestId?}` | `201 SaleDetail` — prices and tax come from the database, never from the client; idempotent on `clientRequestId`                         |
| `POST /sales/suspend`            | same without payments                                                                                                                                     | `201` parked sale (no receipt number, no stock movement, no payment)                                                                     |
| `POST /sales/:id/complete`       | `POST /sales` body                                                                                                                                        | completes a parked sale                                                                                                                  |
| `POST /sales/:id/void`           | —                                                                                                                                                         | `204`; parked sales only                                                                                                                 |
| `POST /sales/:id/refund`         | `{items[{saleItemId, quantityMilli}], reason, restock=true, method=cash}` (`method: wallet` returns the money onto the customer's balance, 0.11.0)        | `SaleDetail` with the new `K-<year>-NNNNNN` refund; `409` when more than the sold quantity is returned                                   |
| `GET /sales`                     | `?status&source&cashierId&q&from&to&page&pageSize`                                                                                                        | `{items, total, page, pageSize, summary{count, totalCents, refundedCents}}` (summary over the whole filter)                              |
| `GET /sales/:id`                 | —                                                                                                                                                         | items, payments, refunds                                                                                                                 |
| `GET /sales/:id/receipt?reprint` | —                                                                                                                                                         | `ReceiptData` (business header from settings, width 58/80 mm); `reprint=true` needs `pos.reprint`, is logged in `print_jobs` and audited |

Money rules enforced by the server: `subtotal = Σ line totals after line discounts`, `total = subtotal − sale
discount`, the sale discount is spread over lines by largest remainder for tax purposes, VAT is derived
from tax-inclusive prices (`price_includes_tax=false` adds it instead), only **cash** may be over-tendered
(change is returned), card/bank payments may not exceed the total, and stock is reserved inside the
same transaction with `SELECT … FOR UPDATE` in product-id order (`409 INSUFFICIENT_STOCK` carries
`productId`, `availableMilli`, `requestedMilli`). Error responses are `{error: {code, message, details?}}`.

**Balance tender (0.11.0).** `payments: [{method: 'wallet', amountCents}]` takes the amount from the
customer's prepaid balance (needs `customerId`, `400 wallet_needs_customer` otherwise). The wallet row
is locked `FOR UPDATE` inside the sale's transaction; `409 wallet_insufficient {balanceCents}` when the
balance is short, `403 wallet_disabled` when `wallet.enabled` is off. `wallet` may not exceed the total
(no change from a balance) and mixes freely with cash. The same tender works for session bills
(`POST /sessions`, `/extend`, `/end`), "pay now" orders and debt repayments.

### Cash register (`cash.view` to read, `cash.open_close` for shifts, `cash.move` for pay-in/pay-out)

| Route                         | Body / query                                             | Result                                                                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /cash/status`            | `?brief=true` (0.37.0)                                   | `{registers, current: CashShiftDetail \| null, requireOpenShift, differenceWarningCents}` — `current` is the open shift of the default register. `?brief=true`: without its `totals` and `movements` (what the top-bar pill polls)     |
| `GET /cash/registers`         | —                                                        | active registers (`0009` seeds _Main register_)                                                                                                                                                                                        |
| `POST /cash/shifts/open`      | `{registerId?, openingCents, notes?}`                    | `201 CashShiftDetail`; `409 CONFLICT` when the register already has an open shift                                                                                                                                                      |
| `POST /cash/shifts/:id/close` | `{countedCashCents, notes?}`                             | closes the shift: `expected_cash_cents` is computed from the ledger inside the same transaction, `difference_cents = counted − expected`; audited                                                                                      |
| `GET /cash/shifts`            | `?registerId&status&from&to&page&pageSize`               | paginated summaries (`from`/`to` are calendar days in the business time zone)                                                                                                                                                          |
| `GET /cash/shifts/:id`        | —                                                        | `CashShiftDetail`: `totals{openingCents, cashSalesCents, salesCount, cashRefundsCents, refundsCount, depositsCents, withdrawalsCents, expensesCents, otherCents, expectedCashCents, salesByMethod[], salesBySource[]}` + `movements[]` |
| `POST /cash/movements`        | `{type: 'deposit' \| 'withdrawal', amountCents, reason}` | `201`; a withdrawal larger than the expected drawer content is `400 INSUFFICIENT_CASH`                                                                                                                                                 |

The drawer ledger (`cash_movements`, signed cents) is written **by the server only**, inside the
transaction that creates the money event: `opening` on open, `sale` for the **net cash** of a sale
(tender − change) or a cash-paid gaming session (reason = receipt number), `refund` for cash refunds,
`expense` for expenses paid from the drawer (`correction` when such an expense is voided),
`deposit` / `withdrawal` for manual moves. Non-cash
tenders are linked to the shift (`payments.shift_id`) for the shift report but never touch the ledger.
With the setting `cash.require_open_shift = true` (default) a cash sale or a cash-paid prepaid session
without an open shift is refused with `409 SHIFT_REQUIRED`; the Admin reacts by opening the
_Open shift_ dialog and retrying the original request once the shift exists.

### Expenses (`expenses.view` / `expenses.manage`)

| Route                       | Body / query                                                                                    | Result                                                                                                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /expenses/categories`  | `?includeInactive`                                                                              | seeded codes (`electricity`, `internet`, `rent`, `salaries`, `repairs`, `hardware`, `cleaning`, `software`, `other`) with `nameEn` / `nameSq`                                                               |
| `POST /expenses/categories` | `{code, nameEn, nameSq}`                                                                        | `201`                                                                                                                                                                                                       |
| `GET /expenses`             | `?from&to&categoryCode&paymentMethod&includeVoided&q&page&pageSize`                             | `{items, total, page, pageSize, totalCents}` (total over the whole filter, voided excluded)                                                                                                                 |
| `POST /expenses`            | `{expenseDate, categoryCode, amountCents, paymentMethod, description, supplierId?, fromDrawer}` | `201`; `fromDrawer=true` requires an open shift and writes an `expense` ledger movement                                                                                                                     |
| `POST /expenses/:id/void`   | `{reason}`                                                                                      | marks the expense void; a drawer expense is reversed with a `correction` movement in **its own** shift, so it can only be voided while that shift is still open (`409` afterwards — book a deposit instead) |

### Customers (`customers.view` / `customers.manage`)

| Route                   | Body / query                                                                 | Result                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /customers`        | `?q&status&page&pageSize`                                                    | paginated summaries (archived customers hidden unless `status=archived`)                                              |
| `POST /customers`       | `{name, phone?, email?, membership?, membershipUntil?, discountBp?, notes?}` | `201`; code `C-000001`, `C-000002`, … from the shared document sequence                                               |
| `GET /customers/:id`    | —                                                                            | detail + `stats{salesCount, salesTotalCents, sessionsCount, sessionsMinutes, lastVisitAt}`, recent sales and sessions |
| `PATCH /customers/:id`  | any subset of the create body + `status: active \| blocked`                  | updated detail                                                                                                        |
| `DELETE /customers/:id` | —                                                                            | archives (never deletes — sales keep their customer link)                                                             |

`GET /sales?customerId=` and `GET /sessions?customerId=` filter history by customer.
`POST /customers` / `PATCH` also take `creditLimitCents` (0 = no limit) — the cap on the customer's
open "pay later" balance; summaries carry `balanceDueCents` (sum of open debt remainders).

**PC login (0.9.0, migration 0019).** `POST` / `PATCH` additionally take `loginUsername`
(2–32 chars `[a-zA-Z0-9._-]`, unique case-insensitively; `null`/`""` removes the login),
`loginPassword` (PIN, ≥ 4 chars — scrypt-hashed, **never returned**; on `PATCH` it is optional and
keeps the current PIN when omitted) and `loginEnabled` (default `true`; `false` blocks the login
without removing it). A new username without a PIN → `400 bad_request {field: "loginPassword"}`; a
taken username → `409 conflict {field: "loginUsername"}`. Summaries carry `loginUsername`,
`loginEnabled`, `lastLoginAt`. Archiving a customer frees the username.

### Customer balance ("balanca") & account statement (0.11.0, migration 0021)

Money a customer pays in advance sits on _their_ name (`customers.wallet_balance_cents`, never
negative) and is spent with the `wallet` tender anywhere a sale is paid. Every change is one
`customer_ledger` row with the running `balance_after_cents`: `wallet_topup` (+, cash into the open
shift), `wallet_payment` (−, a sale / session bill / order / debt repayment), `wallet_refund` (+, a
refunded receipt returned to the balance), `wallet_withdrawal` (−, cash paid back out of the shift).
Top-ups and pay-outs are `payments` of kind `wallet_topup` / `wallet_refund`, show up in the shift
totals as `walletTopUpsCents` / `walletRefundsCents` and are audited (`wallet.topup`,
`wallet.withdrawn`). The master switch is the public setting `wallet.enabled` (default on).

| Route                                 | Permission       | Body / query                                                            | Result                                                                                                                                                                                |
| ------------------------------------- | ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /customers/:id/wallet/topup`    | `wallet.topup`   | `{amountCents ≥ 1, tenderedCents?, note?}`                              | `201 {customer, entry, changeCents}` — cash in the open shift (`cash.require_open_shift` applies); `changeCents` = tendered − amount; `409 conflict` for blocked / archived customers |
| `POST /customers/:id/wallet/withdraw` | `wallet.refund`  | `{amountCents ≥ 1, reason}`                                             | `201 {customer, entry, changeCents: 0}` — cash out of the shift; `409 wallet_insufficient` above the balance                                                                          |
| `GET /customers/:id/wallet`           | `customers.view` | `?page&pageSize`                                                        | `{customer, items: WalletEntry[], total}` — the ledger, newest first, each with `balanceAfterCents`, `receiptNo`, who and when                                                        |
| `GET /customers/:id/statement`        | `customers.view` | `?filter=all\|receipts\|unpaid\|payments\|wallet&from&to&page&pageSize` | `CustomerStatement` — see below                                                                                                                                                       |

The **statement** is a read model over existing tables (no new table): every receipt of the customer
(POS sales, session bills, orders — `kind: sale`) with its date/time, lines, and how it was paid
(`paid{cashCents, walletCents, creditCents, otherCents}`), the state of a receipt sold on credit
(`debt{status, remainingCents, dueDate, settledAt}` — open, partly paid, paid later on a given day,
written off), refunds, debt repayments (`debt_payment`, with `settles[]` = the receipts the money went
to) and wallet top-ups / pay-outs. `totals` cover the whole history: `receiptsCount`, `spentCents`
(net of refunds), `paidCashCents`, `paidWalletCents`, `onCreditCents`, `debtPaidCents`,
`debtOpenCents`, `walletTopUpsCents`, `playSeconds`, `firstVisitAt`. Summaries and details of a
customer carry `walletBalanceCents`.

### Session requests — customers ask for time from the PC (0.9.0)

Setting `requests.enabled` (default on) shows a small **Client** button on the locked screen;
`requests.quick_minutes` (default `[30, 60, 120, 180]`) are the durations offered besides the
station's gaming packages. The flow is **request → staff decision**: the PC never unlocks or extends
by itself — an approval is the normal `POST /sessions` / `POST /sessions/:id/extend` with
`requestId`, which marks the request `approved` **in the same transaction** as the session (so it is
approved exactly once; a second approval → `409 request_not_pending`). Requests never expire; they
end only by a decision, the customer's cancel, or a server auto-cancel with a machine-readable
`reason` (`session_started`, `session_extended`, `session_ended`, `device_revoked`,
`station_disabled`). One pending request per PC.

PC side (device token; the **customer token** from the login — header `x-customer-token`, 20 min,
bound to the device — is needed only to _create_ a request; show/cancel are device-scoped):

| Method | Path                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/client/customer-login`      | `{username, password}` → `{customerToken, expiresAt, customer{id, name, code, walletBalanceCents, balanceDueCents}, pending}`. `401 invalid_credentials` (same message for unknown user / wrong PIN, constant-time), `423 locked {until}` after `security.max_failed_logins` wrong PINs, `403 login_disabled` / `403 blocked`, `403 requests_disabled`. 30 attempts/min per PC; audited (`customer.login`) |
| POST   | `/client/customer-logout`     | forgets the customer token → `{ok: true}`                                                                                                                                                                                                                                                                                                                                                                  |
| GET    | `/client/customer`            | 0.11.0 — `{customer: {id, name, code, walletBalanceCents, balanceDueCents} \| null}`: the signed-in customer (with `x-customer-token`) or, without one, the customer of the running session on this PC. What the PC may show about an account — nothing more (60/min per PC)                                                                                                                               |
| GET    | `/client/request-options`     | `{kind: "start" \| "extend" \| "none", sessionId, quickMinutes, quickPrices{"60": cents \| null}, packages[{id, name, durationMinutes, priceCents}], currency, staffOnline}` — `start` while locked, `extend` while a **prepaid** session runs, `none` otherwise (postpaid, disabled PC)                                                                                                                   |
| POST   | `/client/session-request`     | `{kind, minutes}` (one of the quick durations) **or** `{kind, packageId}` → `201 SessionRequest`. `409 request_pending`, `409 session_active` (start while a session runs), `409 no_session` (extend without a prepaid session), `401 unauthorized` (customer token missing/expired)                                                                                                                       |
| GET    | `/client/session-request/:id` | current state (reconnects / restarts) — only requests of this PC                                                                                                                                                                                                                                                                                                                                           |
| DELETE | `/client/session-request/:id` | the customer takes it back → `cancelled`, `reason: "customer"`                                                                                                                                                                                                                                                                                                                                             |

Admin side: `GET /session-requests?status=&stationId=&limit=` and `GET /session-requests/:id`
(`stations.view`); `POST /session-requests/:id/reject {reason?}` (`stations.control`) — the reason
(≤ 120 chars) is shown to the customer on the PC. `StationSummary.pendingRequest` carries the
waiting request `{id, kind, customerId, customerName, minutes, packageId, packageName,
durationMinutes, requestedAt}` for the PC tile / banner. Every change is announced as the admin event
`request.changed` (payload: `SessionRequest`) and to the PC as `server.request`; on a staff action
the server announces the request result **first**, then mirrors the session command.

### Orders from the PC — drinks & snacks to the seat (0.10.0, migration 0020)

Staff pick **what can be ordered** (Admin › Orders › Menu, `products.client_menu` + order; also a
badge on the Products page); the customer at a PC with a **running session** orders from the widget
(no customer login needed — the order is bound to the session on that device). Prices are frozen on
the order lines at ordering time (live promos included); **money only ever moves through sales /
payments** — accepting an order "pay now" records a normal POS sale (cash tenders, `pos.sell`),
accepting it "on the bill" settles it **inside the session's end transaction** (its lines join the
session sale, `order.bill`), and stock is deducted only when sold / billed, never when ordered.
Settings: `orders.enabled` (master; also hides the widget pill), `orders.allow_note` (≤ 200 chars
to the staff), `orders.settlement` (`ask` | `pay_now` | `on_bill` — the staff default when
accepting; `ask` shows both). Statuses: `pending → accepted (on_bill) → billed | paid | void`,
`pending → paid` (pay now), `pending → rejected` (staff, optional reason shown on the PC),
`pending → cancelled` (customer). A session that ends by itself (prepaid expiry) or is cancelled
leaves its accepted orders **open** for the desk (`/orders?open=true`): collect them with `pay` or
`void` them. Audit: `order.create/accept/pay/reject/void/cancel/bill`.

PC side (device token):

| Method | Path                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/client/menu`           | `ClientMenu {enabled, reason: ok \| disabled \| no_session \| empty, context: session \| locked, allowNote, currency, categories[], items[{productId, name, categoryId, priceCents, oldPriceCents, imageUrl, available}], staffOnline}` — `available: false` (out of stock) stays visible but cannot be ordered. **0.14.0:** `context: locked` = no session runs; with `orders.locked_screen` (default on) the menu is `enabled` anyway, with it off the items are still returned for browsing but `enabled: false, reason: no_session`                   |
| POST   | `/client/orders`         | `{items: [{productId, quantity 1–20}] (1–20 lines), note?}` → `201 StationOrder`. `403 orders_disabled`, `409 no_session` (lock screen with `orders.locked_screen` off), `409 not_on_menu {productId}`, `409 out_of_stock {productId}`; lines of the same product merge; the staff see it within a second (`order.changed` + the bell). From the locked screen the order has `sessionId: null` (the Admin shows it as _PC locked_); accepting it _on the bill_ attaches it to the station's running session or fails `409 conflict {code: session_ended}` |
| GET    | `/client/orders`         | open / recent orders of the running session, plus the station's lock-screen orders (open ones from the last 12 h, closed ones for 15 min — the next guest must not read the previous one's history); also sent in `server.welcome.orders`, newest first                                                                                                                                                                                                                                                                                                   |
| GET    | `/client/orders/:id`     | one order (reconnects / missed pushes) — only orders of this PC                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DELETE | `/client/orders/:id`     | the customer takes a **pending** order back → `cancelled`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/client/session-pause`  | the customer pauses their own session → `SessionSummary`; `403 pause_disabled`, `409 no_session`; idempotent while paused                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/client/session-resume` | _Resume_ on the paused screen → `SessionSummary`; `403 resume_disabled`, `409 no_session`; idempotent while running                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Admin side: `GET /orders?open=true&status=&stationId=&sessionId=&limit=` and `GET /orders/:id`
(`stations.view`); `POST /orders/:id/accept {settlement, payments?, customerId?}`
(`stations.control`; `pay_now` additionally needs `pos.sell` and at least one tender → sale +
receipt; `on_bill` needs the session still running, else `409 conflict` "take the payment now");
`POST /orders/:id/pay {payments, customerId?}` (`pos.sell`; settles an accepted order at the desk
before the session ends); `POST /orders/:id/reject {reason?}` and `POST /orders/:id/void {reason}`
(`stations.control`); `GET /orders/:id/receipt`; `GET /catalog/menu` → `{items}` (`products.view`)
and `PUT /catalog/menu {productIds[]}` (`products.manage`, replaces the whole menu in order). Every
change is announced as the admin event `order.changed` (payload `StationOrder`) and to the PC as
`server.order` (display facts only — nothing the PC must act on).

**Preparation check (0.13.0, migration 0023).** After _Accept_ the desk prepares the order:
`POST /orders/:id/prepare {items: [{itemId, verifiedMilli, verification: 'scan' | 'manual'}]}`
(`stations.control`) stores, per line, how much was verified and how (`verifiedMilli`,
`verification` on `StationOrder.items`; `preparedAt` / `preparedBy` on the order) and pushes
`server.order` so the PC shows _"Prepared — coming to you now"_. Only `accepted` / `paid` /
`billed` orders can be prepared (`409 not_accepted`), **exactly once** (`409 already_prepared`);
lines of another order → `404`, a duplicate line → `400 DUPLICATE`. The Admin dialog scans each
unit with the barcode scanner (`GET /products/lookup?code=` per scan — the right product, the
exact quantity; a product outside the order or an unknown code is refused on the spot) and every
line can be **confirmed by hand** instead; the whole check can be skipped (`Esc`) and done later
from the Orders page. The setting `orders.scan_check` (default on) decides whether the dialog
follows _Accept_ automatically; the audit entry `order.prepare` records `{lines, scanned, manual,
short}`.

### Debts — "pay later" (`debts.give` to sell on credit; `customers.view` to read; `pos.sell` to collect; `customers.manage` to reschedule; `debts.write_off` to forgive)

Permission-gated: a `credit` tender is accepted only from a user whose role has `debts.give`
(seeded for owner, administrator, manager and cashier; revocable per role under Employees › Roles) —
otherwise the whole sale is refused with `403 {code: 'CREDIT_FORBIDDEN'}`. A sale (or a
session bill) paid with `payments: [{method: 'credit', amountCents, dueDate?}]` needs a
`customerId`; the server opens one `customer_debts` row for the credit part (due date defaults to
today + `pos.credit_default_days`), refuses blocked customers and anything over the customer's
credit limit, and never touches the cash drawer for it. `credit` cannot exceed the total (no
change on a debt). Sale details then carry `debt{id, amountCents, remainingCents, dueDate, status}`.

| Route                                  | Body / query                                                                 | Result                                                                                                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /debts`                           | `?filter=open\|overdue\|due_today\|paid\|written_off\|all&customerId&q&page` | paginated debts with customer, receipt, amounts, `remainingCents`, `overdueDays`; open ones oldest due date first                                                              |
| `GET /debts/overview`                  | —                                                                            | `{openCents, overdueCents, dueTodayCents, openCount, overdueCount, debtors}`                                                                                                   |
| `GET /debts/:id`                       | —                                                                            | detail + `payments[]` (method, who, when) + `items[]` of the originating sale                                                                                                  |
| `POST /debts/:id/pay`                  | `{amountCents, method?, tenderedCents?, reference?, notes?}`                 | partial or full repayment; cash goes into the open shift as `customer_payment`; `changeCents` reported; `method: wallet` (0.11.0) takes it from the customer's balance instead |
| `POST /customers/:id/debts/pay`        | same body                                                                    | one amount settles the customer's open debts oldest-first (the last may stay `partial`)                                                                                        |
| `POST /debts/:id/reschedule`           | `{dueDate, notes?}`                                                          | new due date (audited `debt.rescheduled`)                                                                                                                                      |
| `POST /customers/:id/debts/reschedule` | `{dueDate, notes?}`                                                          | one new due date for every open / partial debt of the customer (0.16.0; `customers.manage`; 409 when nothing is open) → `{debts, count}`                                       |
| `POST /debts/:id/write-off`            | `{reason}`                                                                   | remaining amount forgiven, never counted as income (audited `debt.written_off`)                                                                                                |

Repayments are `payments` rows of kind `customer_payment` linked through `debt_payments`; shift
totals show them as `debtPaymentsCents`. Every state change is audited (`debt.opened`, `debt.paid`,
`debt.rescheduled`, `debt.written_off`).

### Suppliers & purchases (`purchases.view` to read; `suppliers.manage`, `purchases.manage`, `purchases.pay` to write)

| Route                          | Body / query                                                                                                                                                                   | Result                                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /suppliers`               | `?q&includeInactive`                                                                                                                                                           | suppliers with `purchasesCount`, `purchasedCents`, `balanceDueCents`, `lastPurchaseAt` (non-cancelled purchases)                                                                                                      |
| `POST /suppliers`              | `{name, businessName?, taxId?, phone?, email?, address?, contactPerson?, notes?}`                                                                                              | `201`; `409` when the name already exists (case-insensitive)                                                                                                                                                          |
| `GET /suppliers/:id`           | —                                                                                                                                                                              | one supplier                                                                                                                                                                                                          |
| `PATCH /suppliers/:id`         | any subset + `isActive`                                                                                                                                                        | updated supplier                                                                                                                                                                                                      |
| `DELETE /suppliers/:id`        | —                                                                                                                                                                              | deactivates (purchases keep their link; inactive suppliers are refused on new purchases with `409`)                                                                                                                   |
| `GET /purchases`               | `?supplierId&status&paymentStatus&from&to&q&page&pageSize`                                                                                                                     | paginated summaries + `summary{count, totalCents, paidCents, dueCents}` over the whole filter (cancelled excluded)                                                                                                    |
| `POST /purchases`              | `{supplierId, supplierInvoiceNo?, orderDate?, expectedDate?, items[{productId, quantityMilli, unitCostCents, taxRateBp}], additionalCostsCents, notes?, receiveNow, payment?}` | `201` detail; reference `B-<year>-NNNNNN`; `total = Σ lines + Σ VAT + additional costs`; `receiveNow` books every line at once, `payment` records a first payment in the same transaction                             |
| `GET /purchases/:id`           | —                                                                                                                                                                              | detail with `items` (ordered / received / returned quantities), `receipts` (deliveries) and `payments`                                                                                                                |
| `POST /purchases/:id/receive`  | `{items?[{purchaseItemId, quantityMilli}], deliveryNoteNo?, notes?}` — no `items` = everything outstanding                                                                     | one `purchase_receipt`; per line a `purchase_receipt` inventory movement, `products.purchase_cost_cents` = this cost and `average_cost_cents` = weighted average of old stock and the delivery; `409` on over-receipt |
| `POST /purchases/:id/payments` | `{method, amountCents, reference?}`                                                                                                                                            | `201` detail; `400` above the open balance; `cash` goes through the drawer as a negative `supplier_payment` movement (needs an open shift when `cash.require_open_shift`)                                             |
| `POST /purchases/:id/cancel`   | `{}`                                                                                                                                                                           | only `draft` / `ordered` purchases with nothing paid; `409` otherwise                                                                                                                                                 |

### Reports (`reports.view`; `reports.export` for CSV)

| Route                 | Query                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reports/sales`  | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (`400` when `from > to`)             | `SalesReport`: `sales{count, grossCents, discountCents, taxCents, netCents, refundedCents, refundsCount, averageCents}`, `byMethod`, `bySource`, `byDay[]`, `byHour[]`, `topProducts[]`, `byCategory`, `gaming{sessionsCount, billedMinutes, amountCents, byStation[]}`, `expenses{count, totalCents, byCategory}`, `cash{shiftsCount, differenceCents, shifts[]}`, `byEmployee`, `generatedAt` |
| `GET /reports/export` | `?kind=sales \| sale_items \| expenses \| sessions \| shifts&from&to` | `text/csv; charset=utf-8` with BOM, `;` separator, `Content-Disposition: attachment` — opens directly in Excel/LibreOffice                                                                                                                                                                                                                                                                      |

Days are bucketed in the **business time zone** (`locale.timezone` setting, default
`Europe/Belgrade`), so a sale at 00:30 local time belongs to the new day even though it is still the
previous day in UTC. CSV timestamps are rendered in the same zone (`YYYY-MM-DD HH:MM:SS`).

#### One file with everything, for an AI (0.39.0; `reports.export_all`)

«Skedar për AI» on the Reports page: the summaries of the period and every sale, PC session, drawer
and stock movement … in one JSON and/or text file. It holds far more than any report, so it has a
permission of its own (owner and admin by default, migration 0064). The file is made as a **job**.
Layout, rules and measurements: [data-file.md](data-file.md).

| Route                                                 | Body / query                                               | Result                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /reports/data-file`                             | `{from?, to?, formats, parts?, hideCustomers?, language?}` | `202 {jobId}`. `formats`: `json`, `txt` or both. `from` + `to` (`YYYY-MM-DD`, both or neither): neither = the whole history. `parts`: any of `sales`, `gaming`, `cash`, `stock`, `purchases`, `customers`, `lists`, `audit` (default: all but `audit`; `[]` = summaries only). `language`: `sq` (default) or `en`. `409 EXPORT_BUSY` while one is being made                                                |
| `GET /reports/data-file/jobs/:id`                     | —                                                          | `DataExportJobStatus`: `{id, state: 'running' \| 'succeeded' \| 'failed', percent, phase, current, total, startedAt, finishedAt, error{code, message}?, result?}` — `current` / `total` are rows; `percent` never goes back. `result`: `{id, from, to, wholeHistory, parts, hideCustomers, language, counts{<table>: rows}, totalRows, files[{format, fileName, sizeBytes, sha256}], createdAt, expiresAt}` |
| `POST /reports/data-file/:id/:format/download-ticket` | `{}`                                                       | `{ticket, expiresAt}` — valid 10 minutes for the download of that one file, so that it can be saved as an ordinary download                                                                                                                                                                                                                                                                                 |
| `GET /reports/data-file/:id/:format/download`         | — or `?ticket=`                                            | the file (`application/json` or `text/plain`, UTF-8, `content-length`, `content-disposition: attachment`, `cache-control: no-store`); with a ticket no sign-in is needed (`403 TICKET_INVALID`); `404` once the export was deleted or has expired                                                                                                                                                           |
| `DELETE /reports/data-file/:id`                       | —                                                          | `204` — deletes the server's copy of the files now. While the file is still being made it **cancels** the job instead: it stops at its next query (within a moment), ends as `failed` with `EXPORT_CANCELLED`, and nothing of it stays on the disk                                                                                                                                                          |

Phases of the job: `starting`, `counting`, `summary`, then one per table written (`sales`,
`refunds`, `sessions`, `timeCredits`, `reservations`, `orders`, `shifts`, `cashMovements`,
`expenses`, `stockMovements`, `stockCounts`, `purchases`, `staffPurchases`, `debts`,
`customerLedger`, `invoices`, `products`, `offers`, `pricing`, `packages`, `stations`, `customers`,
`suppliers`, `users`, `audit`), `finishing`. A failed job carries `EXPORT_INCOMPLETE` (a table gave
a different number of rows than were counted — no file is handed over), `EXPORT_CANCELLED` (given
up with `DELETE`), `NOT_ENOUGH_SPACE` or `EXPORT_FAILED`.

The server keeps the files for one hour and for at most three exports, deletes them when it starts,
and writes `report.data_file` (severity `warning`) to the action log for every file made.

### Backups (`backups.manage`)

| Route                       | Body / query                                       | Result                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /backups`              | `?includeDeleted&limit`                            | `{directory, schemaVersion, schedule{enabled, time, keepCount, nextRunAt}, items[BackupSummary]}`                                                                                                                                                                                                                               |
| `POST /backups`             | `{}`                                               | `201` — writes a `manual` archive (consistent snapshot of every table) and records it                                                                                                                                                                                                                                           |
| `POST /backups/upload`      | `?fileName=` + raw `application/octet-stream` body | `201` — stores a copied archive (≤ 64 GB) after validating its manifest; `400` for anything that is not a LIKApcs archive or JSON backup (told from the first bytes, not the name), `409 ARCHIVE_CORRUPT` for a JSON backup that was cut off or re-written; a taken name gets `-2`, `-3`; password of an `.enc` file: see below |
| `GET /backups/:id`          | —                                                  | one summary                                                                                                                                                                                                                                                                                                                     |
| `GET /backups/:id/download` | — or `?ticket=`                                    | the archive (`application/gzip`; `application/json` for a `.likapcs-backup.json` file, `content-disposition: attachment`); with a ticket no sign-in is needed (`403 TICKET_INVALID`)                                                                                                                                            |
| `DELETE /backups/:id`       | —                                                  | removes the file, marks the history row `deleted`                                                                                                                                                                                                                                                                               |
| `POST /backups/:id/restore` | `{password, confirm: true, archivePassword?}`      | `403 PASSWORD_MISMATCH` unless the caller's own password matches; `409 ARCHIVE_NEWER` (archive of a newer version); `409 BACKUP_BUSY` while another backup/restore runs; otherwise `RestoreResult` (see `docs/backups.md`)                                                                                                      |

Admin WebSocket event `system.restored` follows a successful restore; Admin apps reload every view.

#### Backup file and restore with a percentage (0.38.0)

Long operations run as a **job**: the call answers `202 {jobId}` at once and the job is read with
`GET /backups/jobs/:id`. That route needs **no sign-in** (the id is the key) and never touches the
database, so it answers while a restore holds every table — a signed-in request waits until the
restore's transaction ends.

| Route                               | Body / query                                  | Result                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /backups/file`                | `{password?, format?}`                        | `202 {jobId}` — one archive with every table and every uploaded file, read back against its own manifest before it counts as written. With `password` the file is encrypted with it (else with this PC's backup password, when one is set). `409 BACKUP_BUSY` while another runs 0.41.0: `format` is `'archive'` (default, `.likapcs-backup.tar.gz`) or `'json'` (one JSON document, `.likapcs-backup.json`); `password` has at least 4 characters |
| `GET /backups/jobs/:id`             | — (no sign-in)                                | `BackupJobStatus`: `{id, kind: 'backup' \| 'restore', state: 'running' \| 'succeeded' \| 'failed', percent, phase, current, total, startedAt, finishedAt, error{code, message}, backup{backup, contents, verified, directory}, restore: RestoreResult}`. `percent` never goes backwards and is 100 only on success. Kept for one hour (the last 20 jobs); `404` afterwards                                                                         |
| `POST /backups/:id/download-ticket` | `{}`                                          | `{ticket, expiresAt}` — valid 10 minutes for `GET /backups/:id/download?ticket=` of that archive only, so a browser can save the file as an ordinary download                                                                                                                                                                                                                                                                                      |
| `POST /backups/:id/restore-job`     | `{password, confirm: true, archivePassword?}` | `202 {jobId}`. Refused at once, before any work: `403 PASSWORD_MISMATCH`, `400 ARCHIVE_PASSWORD_REQUIRED`, `403 ARCHIVE_PASSWORD_WRONG`, `409 ARCHIVE_NEWER`, `409 BACKUP_BUSY`                                                                                                                                                                                                                                                                    |
| `POST /system/restore/upload`       | `?fileName=` + raw body (no sign-in)          | `201 {backup, contents}` — **only while no user exists** (`409 NOT_FRESH_INSTALL` otherwise): the first screen of a new installation sends the backup file here                                                                                                                                                                                                                                                                                    |
| `POST /system/restore`              | `{backupId, archivePassword?}` (no sign-in)   | `202 {jobId}` — restores that archive on the empty installation. Refused at once: `400 ARCHIVE_PASSWORD_REQUIRED`, `403 ARCHIVE_PASSWORD_WRONG`, `409 ARCHIVE_NEWER`, `409 BACKUP_BUSY`; `409 NOT_FRESH_INSTALL` once a user exists                                                                                                                                                                                                                |

The password of an encrypted archive is sent with an upload in the header `x-archive-password-utf8`
(percent-encoded UTF-8; a header cannot carry every letter as it is) or, for older callers, in
`x-archive-password`.

Phases of a backup job: `database`, `files`, `packing`, `verifying`, `encrypting` (only with a
password), `finishing`. Phases of a restore job: `checking`, `decrypting` (only for an `.enc` file),
`unpacking`, `upgrading` (only for an archive of an older version), `safety_copy`,
`restoring_database`, `checking_references`, `restoring_files`. A failed job carries one of:
`ARCHIVE_INCOMPLETE` (a table or a file is missing or was changed — nothing was restored),
`ARCHIVE_CORRUPT` (0.41.0: a JSON backup that was cut off or changed — nothing was restored),
`ARCHIVE_REFERENCES_BROKEN` (0.41.1: a row of the backup points at a row that is not in it; the
message names the table — nothing was restored),
`ARCHIVE_UPGRADE_FAILED`, `NOT_ENOUGH_SPACE`, `RESTORE_FILES_INCOMPLETE`.

**JSON backup (0.41.0).** `BackupSummary.format` is `'archive'` or `'json'`. A JSON backup goes
through every route above exactly like an archive: it is uploaded as a raw
`application/octet-stream` body (not `application/json`), restored by the same jobs and encrypted
the same way (`.likapcs-backup.json.enc`). A server older than 0.41.0 ignores `format` and writes an
archive; it refuses a JSON file at upload with `400`. The layout of the file is in
`docs/backups.md`, "JSON backup file".

`RestoreResult` adds `filesRestored`, `fileBytesRestored`, `verified` (every table and file matched
its checksum; `false` for an archive from before 0.38.0, which lists sizes only), `archiveVersion`,
`archiveSchemaVersion`, `upgraded` and `identityAdopted` (the server took over the installation id of
the archive, so the gaming PCs of the old main PC connect to this one without a new approval).

### Updates (`updates.manage`; the events route only needs a signed-in user)

| Route                         | Body                                                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /system/updates`         | —                                                                           | `UpdatesOverview`: `server{version, schemaVersion, startedAt}`, `targetVersion` (= the server version — clients follow the server), `latest{admin, client, serverUpdateAvailable}` from the cached manifests, `check{checkedAt, ok, error, feedUrl}`, `policy` (the `updates.*` settings), `clients[]` (approved devices with `state: current / outdated / newer / unknown`, online flag and last update run), `counts`, `history[]` (last 50 `update_history` rows) |
| `POST /system/updates/check`  | `{}`                                                                        | Fetches `latest.json` and `latest-client.json` from the release feed (10 s timeout each, independent of each other), upserts `application_versions` (`is_latest` moves to the newest row) and returns the refreshed overview. Never fails the request — a feed problem is reported in `check.error`                                                                                                                                                                  |
| `POST /system/updates/push`   | `{}`                                                                        | Same as `POST /devices/update-outdated`: `update.apply` to every online client older than the server                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /system/updates/events` | `{component: 'admin' \| 'server', fromVersion?, toVersion, status, error?}` | `201 UpdateHistoryEntry` — the Admin app reports its own completed self-update at the first start after it; `client` runs come only from WebSocket events and are rejected here (`400`)                                                                                                                                                                                                                                                                              |

The release feed defaults to `https://raw.githubusercontent.com/astlika/LIKApcs/release-feed` (the
`release-feed` branch, written by the Release workflow — the release page itself only carries the two
installers) and can be
pointed at a local mirror with `LIKAPCS_UPDATE_FEED_URL` (offline venues). When
`updates.check_on_startup` is on, the server checks once at start-up; it also records its own
version change in `update_history` (`component = 'server'`) whenever it starts with a version
different from the last recorded one. Installing is never done by the server: the signed Tauri
updater inside the Admin and Client apps verifies and applies the installers.

### Invoices (`invoices.view` to read/print, `invoices.manage` to issue/void)

An invoice is an A4 document (`F-<year>-NNNNNN`, gap-free from `document_sequences`) issued for one
**completed** sale. The buyer details are snapshotted at issue time; the lines, taxes and payments
always come from the immutable sale. Only one live invoice can exist per sale (a voided invoice keeps
its number and the sale can be invoiced again with the next number).

| Route                        | Body / query                                                                                          | Result                                                                                                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /invoices`              | `?status=issued\|void&customerId&q&from&to&page&pageSize` (`from`/`to` are ISO datetimes)             | `{items[InvoiceSummary], total, page, pageSize, summary{count, totalCents}}` — the summary counts only `issued` invoices of the filtered period; `q` matches number, buyer name, buyer tax id and receipt number                                 |
| `GET /invoices/:id`          | —                                                                                                     | `InvoiceDetail` = summary + the full `SaleDetail` (lines, payments, refunds)                                                                                                                                                                     |
| `GET /invoices/:id/document` | —                                                                                                     | `InvoiceData` for rendering: `{invoice, sale, business{…}, bankDetails, footer, isReprint}`. Every call increments `print_count`, writes a `print_jobs` row (`document_type='invoice'`) and, from the second time on, audits `invoice.reprinted` |
| `POST /invoices`             | `{saleId, customerId?, billingName, billingTaxId?, billingAddress?, billingEmail?, notes?, dueDays?}` | `201 InvoiceSummary`. `409` unless the sale is `completed`/`partially_refunded`; `409 INVOICE_EXISTS` (`details{invoiceId, invoiceNo}`) when the sale already has a live invoice. `dueDays` defaults to the `printing.invoice_due_days` setting  |
| `POST /invoices/:id/void`    | `{reason}` (≥ 3 characters)                                                                           | `InvoiceSummary` with `status='void'`, `voidedAt/By`, `voidReason`; `409` when already void                                                                                                                                                      |

Issuing, voiding and reprinting are audit-logged (`invoice.created`, `invoice.voided`,
`invoice.reprinted`). `SaleSummary`/`SaleDetail` carry `invoiceId`/`invoiceNo` of the live invoice so
the Sales screen can show the link. The document itself is rendered by the Admin app
(`components/invoices/invoice-document.ts`) in the operator's language and printed through an
isolated iframe, so the A4 layout never depends on the application stylesheet.

### Client registration (no bearer token; rate-limited per IP)

| Method | Path                                | Notes                                                                                                                                                                                                                                                                                                         |
| ------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/client/register`                  | `{machineId, hostname, osInfo?, appVersion, registrationSecret}` → `202 {registrationId, status:'pending'}` (`200` if already approved). An approved device may re-register (reinstall) **only until its token has been collected**; afterwards the stored secret is kept and staff must _re-issue the token_ |
| GET    | `/client/registration/:id?secret=…` | `{status}`; when approved, **the first successful poll** also returns `deviceToken` and `station`. Subsequent polls never return the token again                                                                                                                                                              |

### Client PC → server, with the device token (`Authorization: Bearer <device token>`)

| Method | Path                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/client/staff-unlock` | `{username, password, minutes?}` typed by a staff member on the locked PC (a left click anywhere on the locked screen or Ctrl+Alt+A opens the dialog; `display.staffLoginUsername` pre-fills the username). The **server** verifies the account (same lockout rules as `/auth/login`, 10 attempts/min per IP) and requires `stations.unlock`; `409 session_active` while a customer session runs, `409 conflict` when the PC's socket is not connected. Success → `{until, byName, minutes}` and the `unlock` command is sent to the PC                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| POST   | `/client/staff-lock`   | ends the grant early (the _Lock_ button on the PC widget) → `StationSummary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/client/ads`          | lock-screen slideshow feed: `{items: [{id, kind, name, body, priceCents, oldPriceCents, badge, imageUrl, categoryName, theme, durationSeconds, style, accent, cta, endsAt, weight, videoUrl}], albums: [{id, name, layout, grid, imageFit, caption, style, intervalSeconds, shuffle, items}], nextChangeAt}` (0.10.0 fields after `durationSeconds`; `nextChangeAt` = next weekly-schedule flip, see _Ads v2_; `albums` (0.12.0) = the same slides grouped in playback order — `id: null` first for slides in no album, look fields null = the owner's default — a 0.12+ PC plays album by album, older PCs use the flat `items`) — the owner's **live** ads in display order (0.7.0; was "every active product with a photo" in 0.6.x). Product items: `priceCents` is the promo price while a promo is live and `oldPriceCents` the crossed-out regular one (else null); `body` is the optional text line; custom slides have `priceCents: null`. `imageUrl: null` = text slide (a picture that fails to load is rendered as a text slide too, never skipped). `theme` / `durationSeconds` (0.7.1) are per-slide look and time (null = defaults). `imageUrl` is server-relative (`/api/v1/files/products/…`, public). Loaded on connect, on every `server.display` and every 10 min while locked |

The PC never evaluates credentials or permissions itself; it only relays them over the pinned,
device-authenticated connection and shows the server's answer.

### Global search (any signed-in user; 0.15.0)

`GET /search?q=<text>&limit=<1–20, default 6>` → `{ q, exact, hits }`. One query across receipts
(`R-`), refunds (`K-`), invoices (`F-`), purchases (`B-`, also the supplier's own invoice number),
customers (name / phone / e-mail / code / PC username), products (name / SKU / barcode) and
stations (code / name / number). Each kind is included only when the caller holds its page
permission (`pos.sell` for receipts + refunds, `invoices.view`, `purchases.view`,
`customers.view`, `products.view`, `stations.view`) and is capped at `limit` rows; `%` and `_`
are matched literally. Document numbers are understood in every spelling — `R-2026-000123`,
`r123`, `R2026000123`, `R-2026-123` — and when the text names exactly one document it is returned
as `exact` and placed first in `hits`. A bare number (`123`) lists matching documents but is never
`exact`. Hits are discriminated by `kind` (`sale | refund | invoice | purchase | customer |
product | station`) and carry only what the palette shows (number, name, total, status, …) plus
the id to open; a refund hit also carries its `saleId`.

### Customer display feed (0.16.0)

`GET /ads/feed` — any signed-in user. What the counter's customer-facing screen plays while no
sale is open: `{ feed: ClientAdsFeed, ads: ClientDisplayConfig['ads'], businessName, language,
currency }` — the same live slides / albums a PC gets (`clientFeed` without a station filter)
plus the owner's default look the albums resolve against. The Admin's main window fetches it
(refetch on the admin WebSocket event `ads.changed`, no payload) and pushes it to the display
window over Tauri events / `BroadcastChannel` together with the live `DisplayState` (idle / sale /
paying / done); the display window itself holds no token and never calls the server.

### Import from another program (`backups.manage`; 0.15.0, migration 0026)

`POST /imports/analyze { data }` → `ImportAnalysis` — recognises a LIKApos Pro backup (JSON) and
previews it: per entity (`products`, `customers`, `debts`, `sales`, `expenses`) the row count,
how many are already linked from an earlier run, the money involved, date range and a sample;
plus notes (variants flattened, invalid barcodes, PINs shorter than 4, …) and the parts that are
never imported (staff, cash drawer, audit/portal logs, loyalty points, supplier orders, settings).
Nothing is written. `POST /imports/run { data, entities[], dryRun?, fileName? }` → `ImportReport`
— `dryRun: true` performs the whole import inside a transaction and rolls it back (exact
created / skipped / failed counts, no side effects, no backup); a real run first takes a
`pre_import` backup, then imports in ONE transaction, records `import_runs` + `import_links`
(external id → internal id, which makes a second run of the same file skip everything already
imported) and an `import.completed` audit entry, and finally downloads product pictures from the
links in the file in the background (progress via `GET /imports/status`). Both POST routes
accept bodies up to 256 MB. Imported sales get no receipt number and do not move stock; the old
TXN number is kept in the notes.

### Audit (`audit.view`)

`GET /audit-logs?page&pageSize&action&actorUserId&entityType&from&to&search`,
`GET /audit-logs/actions` (distinct action names for the filter).

## 3. WebSocket — Admin (`/ws/admin`)

```
Admin → Server   { "type": "admin.hello", "token": "<bearer token>", "protocolVersion": 1 }
Server → Admin   { "type": "server.welcome", "protocolVersion": 1, "serverVersion": "0.1.0", "serverTime": "…" }
Server → Admin   { "type": "server.event", "event": "station.changed" | "device.registered" | "device.changed"
                   | "session.changed" | "request.changed" | "notification" | "system.restored" | "permissions.changed",
                   "payload": {...}, "ts": "…" }
                   // session.changed carries the full SessionSummary; station.changed follows it
Admin → Server   { "type": "admin.ping" }      →   { "type": "server.pong", "serverTime": "…" }
```

The first frame must be `admin.hello` within 10 s. Invalid token → `4001`. The Admin app treats
events as _cache invalidation_: it refetches the affected lists rather than trusting the payload
blindly, so a missed event can never leave the UI permanently wrong.

## 4. WebSocket — Client (`/ws/client`)

### Handshake

```
Client → Server  { "type": "client.hello", "token": "<device token>", "appVersion": "0.1.0",
                   "protocolVersion": 1, "machineId": "<same id used at registration>",
                   "hardware"?: { "cpu", "cpuCores", "cpuThreads", "gpus": [...], "ramTotalMb", "os", "diskTotalMb",
                                  "network": [{ "name", "description", "mac", "ipv4", "up", "wakeOnMagicPacket" }],
                                  "fastStartup" } }
Server → Client  { "type": "server.welcome", "protocolVersion": 1, "serverVersion": "…", "serverTime": "…",
                   "station": { "id", "number", "code", "name" },
                   "heartbeatIntervalSeconds": 10, "offlineAfterSeconds": 30,
                   "language": "sq", "welcomeMessage": "…", "businessName": "…",
                   "session": null | { "id", "status", "startedAt", "endsAt", "pausedAt", "remainingSeconds",
                                       "billing"?: { "billingMode" /* prepaid | postpaid | endpay */, "paidCents", "dueCents" /* end pay, 0.14.0 */,
                                                     "terms", "billableSeconds", "asOf" } },
                   "maintenance": null | { "until": "…", "byName": "…" },
                   "display": { "widgetSize", "widgetPosition", "widgetStyle" /* one of 13 designs, 0.13.0 */, "widgetShowPayment", "lockTitle",
                                "currency", "staffLoginUsername", "customerLogin",
                                "orders", "ordersLocked" /* 0.14.0: menu on the locked screen */,
                                "ads": { "enabled", "layout", "transition", "intervalSeconds", "showPrice",
                                         "grid", "fullscreen", "showClock", "showBrand", "showStation", "showStatus",
                                         "showCategory", "showProgress", "imageFit", "caption", "motion",
                                         "background", "tickerText" } },
                   "request": null | { "id", "kind", "status", "reason", "decidedAt" } }   // 0.9.0
```

`hardware` (0.6.0) is the PC's static specification as the OS reports it — fields the OS does not
expose are simply absent, nothing is guessed. The server stores it in `station_devices.hardware`
and shows it in the Admin (Stations → selected PC, and the station detail dialog). `network`
(0.7.0) lists the physical adapters — MAC normalised to `AA:BB:CC:DD:EE:FF`, current IPv4, link
state and the Windows "wake on magic packet" flag (`null` = could not be read) — and `fastStartup`
mirrors the Windows Fast-startup switch; both feed the Wake-on-LAN readiness in the Admin and the
MAC the server addresses. Older clients send neither (`network` defaults to `[]`).

`session.billing` (0.6.0) carries **display-only** money facts: for a prepaid session the amount
paid for the booked time, for an open (postpaid) session the pricing terms plus a billable-seconds
snapshot (`asOf`) that the widget counts on from, frozen while paused. The same object travels in the
`session.start` / `session.resume` / `session.extend` command payloads. `session.pause` carries
`{sessionId, remainingSeconds, pausedBy: "staff" | "customer" | "grace", autoResumeAt}` and
`session.resume` adds `by: "staff" | "customer" | "auto"` (0.10.0) — the PC shows a full-screen
_paused_ cover until the resume arrives. The real invoice is always
computed by the server when the session ends — the PC never bills.

`display` (0.6.0) mirrors the `client.*` settings (countdown widget size / corner / style /
paid-or-owed line, lock-screen title brand-or-station-code, product slideshow) plus the currency.
`display.ads` (0.8.0, migration 0018) also carries the whole look of the locked screen: `grid`
(`2x2 | 3x2 | 4x2 | 3x3 | 4x3 | 4x4` — products per grid page = columns × rows), `fullscreen` (the
slideshow fills the screen; title / clock / PC pill / status strip become overlays), the overlay
switches `showClock`, `showBrand`, `showStation`, `showStatus`, the slide switches `showCategory`,
`showProgress` (page dots + progress bar), `imageFit` (`contain | cover`), `caption`
(`bottom | top | hidden`, big-photo layout), `motion` (slow zoom on big pictures), `background`
(backdrop preset, same names as the ad themes) and `tickerText` (scrolling line, `''` = none).
Older clients ignore the fields they do not know; defaults reproduce the 0.7.x look.
`display.wallet` (0.11.0) mirrors `wallet.enabled`: with it on, the customer dialog on the PC shows
"Your balance" even when it is 0.00; the countdown widget shows a balance pill only while there is
money on the account.
`display.widgetStyle` (0.13.0) is one of thirteen widget designs — `detailed`, `minimal`,
`minutes`, `minutes-money`, `compact`, `pill`, `ring`, `dot`, `strip`, `digital`, `glass`, `neon`,
`ticket` (`packages/shared/src/widget-designs.ts` describes each one: transparent or not, how much
money it shows, its footprint per size). The PC sizes its always-on-top window to the design's
footprint, makes the window transparent for the see-through designs and shows the actions (more
time / pause / order) only while the pointer is over the widget. Designs without text fall back to
`detailed` while something must be read (a notice, a flash, offline). An unknown id (a newer Admin)
falls back to `detailed`.

Failure codes (`server.error` is sent first, then the socket closes):

| Close code | Meaning                                                          |
| ---------- | ---------------------------------------------------------------- |
| 4001       | unauthorized (bad token / machine-id mismatch / revoked)         |
| 4002       | protocol error (malformed frame, hello timeout, duplicate hello) |
| 4003       | incompatible protocol or app version                             |
| 4004       | replaced by a new connection from the same device                |
| 4005       | device revoked by an administrator                               |
| 4010       | server shutting down                                             |

`session: null` means the PC **must be locked** — unless a live staff `maintenance` grant is present
(`until` in the future, compared with `serverTime`), in which case the PC stays open and re-locks
itself at `until`. The client never decides on its own that time is up for billing purposes — it
only displays the authoritative `endsAt` and locks when told (or when it has lost the server beyond
the grace period, as a safety measure).

### Steady state

```
Client → Server  { "type": "client.heartbeat", "ts": "…", "sessionId": null, "locked": true,
                   "metrics": { "cpuPercent": 12, "memoryUsedMb": 2048, "memoryTotalMb": 16384, "diskFreeMb": 120000,
                                "cpuTempC": 45, "gpuTempC": null, "uptimeSeconds": 120 } }
Server → Client  { "type": "server.heartbeat_ack", "serverTime": "…" }

Server → Client  { "type": "server.display", "display": {...same shape as in server.welcome...},
                   "businessName": "…", "welcomeMessage": "…", "language": "sq" }

Server → Client  { "type": "server.request", "request": { "id": "<uuid>", "kind": "start" | "extend",
                   "status": "pending" | "approved" | "rejected" | "cancelled", "reason": null | "…",
                   "decidedAt": null | "…" } }
                   // 0.9.0: the answer to the customer's request; an approval is followed by the
                   // real session.start / session.extend command. server.welcome carries the
                   // still-pending request as "request" so a restarted PC keeps showing it.

Server → Client  { "type": "server.order", "order": { "id": "<uuid>", "number": 12,
                   "status": "pending" | "accepted" | "paid" | "billed" | "rejected" | "cancelled" | "void",
                   "settlement": null | "pay_now" | "on_bill", "totalCents": 420, "reason": null | "…",
                   "items": [{ "name": "…", "quantity": 2, "lineTotalCents": 300 }] } }
                   // 0.10.0: the staff's answer to an order from this PC. server.welcome carries the
                   // session's still-open orders as "orders" so a restarted PC keeps showing them.

Server → Client  { "type": "server.customer", "customer": { "id": "<uuid>", "name": "…", "code": "C-000012",
                   "walletBalanceCents": 1460, "balanceDueCents": 0 } | null }
                   // 0.11.0: the account of the customer this PC plays on changed (top-up at the desk,
                   // a balance payment, a debt settled) — sent after the commit to every PC whose running
                   // session belongs to that customer. Display facts only; the PC may also ask with
                   // GET /client/customer (it does on session start and reconnect).

Server → Client  { "type": "server.command", "commandId": "<uuid>", "seq": 7,
                   "command": "session.start" | "session.pause" | "session.resume" | "session.extend"
                            | "session.end" | "lock" | "unlock" | "message.show"
                            | "power.restart" | "power.shutdown" | "update.apply" | "wol.configure"
                            | "tasks.end",
                   "payload": {...}, "issuedAt": "…", "expiresAt": "…" }
                   // tasks.end payload: { "exes": ["steam.exe", …] } — the owner's list, filtered
                   // by the server; the client filters again and refuses protected names.
Client → Server  { "type": "client.ack", "commandId": "<uuid>", "ok": true }
                 { "type": "client.ack", "commandId": "<uuid>", "ok": false, "error": "…" }

Client → Server  { "type": "client.event", "event": "locked" | "unlocked" | "session_expired_locally"
                            | "maintenance_ended" | "update_status" | "error" | "hardware"
                            | "wol_configured" | "tasks_ended", "payload": {...} }
                   // tasks_ended payload: { "closed": [...], "notRunning": [...],
                   //   "failed": [{ "exe": "…", "error": "…" }], "skipped": [...] }
```

`hardware` (0.6.1) carries the same `HardwareInfo` object as `client.hello.hardware`, for the case
where the PC finished reading its specs (the GPU lookup takes a moment on first start) after it
had already said hello. The server stores it and broadcasts `station.changed`; a malformed payload
is ignored.

Every `metrics` field except `uptimeSeconds` is optional / nullable (temperatures in particular are
rarely exposed on consumer Windows installs). The server keeps the **latest** sample per connected PC
in memory and serves it as `device.metrics` (with `at`) on `/stations` and `/devices`; it is `null`
while the PC is offline. `server.display` is pushed to every connected PC the moment a `client.*`
setting (or the business name / welcome text / default language / currency) changes — and whenever an
ad changes (the PCs refetch `/client/ads` on it) — so the owner sees the result on the gaming PCs
without a reconnect.

`maintenance_ended {reason: 'expired' | 'staff'}` is informational: the PC reports that it locked
itself at the end of a staff grant (or that staff pressed _Lock_); the server's own sweep and the
`/client/staff-lock` call remain authoritative for the station status.

Command rules (enforced by the server and mirrored by the client agent,
`apps/likapcs-client/src/lib/protocol.ts`):

1. Commands are only sent to **approved, currently connected** devices.
2. `seq` increases monotonically per connection; a client must ignore a command whose `seq` is not
   greater than the last one it processed, and any command past `expiresAt`.
3. Every command is acknowledged **exactly once**; the server ignores duplicate or unknown acks and
   times out un-acked commands (the issuing API call then fails loudly instead of pretending).
4. There is no generic "run this program" command. Power actions require the `stations.power`
   permission and are audited.
5. The client additionally rejects commands issued more than 120 s in the future (clock skew or a
   replayed capture), remembers the last 500 `commandId`s per connection and only unlocks the screen
   for a `session.*` command whose `sessionId` matches, or for an explicit `unlock`. A `session.end`
   or an expiry it detects locally (`session_expired_locally`) always locks immediately; the server
   remains the billing authority.
6. **Server pinning.** After the first successful registration the client stores the server URL and
   the server's `installationId` (from UDP discovery or a staff-entered address). It reconnects only
   to that server; rediscovery (after 6 failed connection attempts) accepts a new address only if it
   announces the same `installationId`. A client that must move to another installation is revoked in
   the Admin app (or “Forget pairing” in the client settings while staff-unlocked) and re-paired.
   - **When that server is gone (0.42.1).** Both ways above need the old server: it revokes, and it
     verifies the staff unlock that opens the connection settings. A shop that put LIKApcs on a
     new main PC was left with PCs pinned to a server that would never answer again. The way out
     is **this PC's admin**: a name and password typed into the same dialog as the staff unlock
     (Ctrl+Alt+A, lock screen only) and checked **on the PC itself** before anything is sent. A
     match opens the client settings with the connection unlocked (address field, “Forget
     pairing”) for 5 minutes; no request leaves the PC, the server is not told and nothing is
     unlocked. Any other name goes to the server exactly as before; the admin's name with
     another password is passed on too (a staff account may carry the same name), and only when
     the server does not accept it either does it count as a wrong admin password. Five of those
     in a row shut the admin sign-in for 5 minutes (kept across restarts). The dialog shows
     nothing of this.
   - **The admin sign-in is per PC.** Every client starts with the same pair (constants in
     `apps/likapcs-client/src/lib/admin-login.ts`; in a public repository that is public
     knowledge, and the admin's panel warns while a PC is still on it). The owner changes it in
     that panel; what is stored is a salted PBKDF2-SHA256 hash (150 000 rounds) in the client's
     secret store, entry `admin-login`, next to the wrong-password count `admin-guard`. A missing
     or unreadable `admin-login` entry means the starting pair again: an owner who forgot his own
     removes the entry (Windows, as the user the client runs under, with the client not running:
     `cmdkey /delete:admin-login.LIKApcs-Client`). The same reasoning as for the pairing applies:
     this guards the lock screen, not a Windows account somebody already has in his hands.
   - **Forgetting takes effect at once (0.42.1).** The connection and registration loops stop as
     soon as the pairing is forgotten or another address is typed (before, a connected PC came
     back a second later with the token it still held in memory and stayed with its server until
     the client was restarted). What the old server had put on the screen is cleared, and the
     installation just left is remembered (`left-installation`): discovery tries every other
     installation first, so with the old and the new main PC both switched on the PC goes to the
     new one. It still returns to the old one when nothing else answers; a typed address or a
     completed approval clears the entry.
7. **Address selection.** A discovery reply carries every IPv4 address of the main PC (`urls`),
   including virtual adapters (VirtualBox, Hyper-V, VPN). The client never trusts the order: it
   probes `GET /system/health` on the address the UDP reply _came from_ first, then on the advertised
   ones (in parallel, 2.5 s), and pins the first that answers. When a server is found by discovery but
   no address answers, the lock screen says so and points at the Windows Firewall fix in Admin
   (Gaming Stations → Connect a PC → Allow now). Staff can also type an address on the lock screen;
   it is normalised (`192.168.1.10` → `http://192.168.1.10:4700`), probed, and the error is specific
   (no answer / not a LIKApcs server / a different installation than the one this PC is paired with).

### Presence

A device is _online_ while its socket is open. Missing heartbeats for `offlineAfterSeconds` → the
server closes the socket (`timeout` in the connection log) and the station turns _offline_. A new
connection from the same device replaces the old one (`4004`), so a flapping Wi-Fi link never leaves
two live sockets.

0.37.0 — every heartbeat is answered and updates the PC's state in memory (online, load, locked),
but not every one is written to the database: `station_devices.last_seen_at` is written on the
first heartbeat of a connection, when the address, version, `locked` or `sessionId` changes, once
a minute otherwise, and when the PC disconnects. The `lastSeenAt` of a connected PC in
`StationSummary.device` / `StationDeviceSummary` is the time of its last heartbeat.

## 5. Registration flow (end-to-end)

```
Client PC                         Server                              Admin
   │ POST /client/register ───────▶│ create station_devices (pending)    │
   │ ◀── 202 {registrationId} ─────│ broadcast device.registered ───────▶│ "Devices awaiting approval"
   │ GET /registration/:id?secret ▶│ {status:'pending'}                  │
   │        … every 5 s …          │                                     │ approve → station PC 02
   │ GET /registration/:id?secret ▶│ {status:'approved', deviceToken, station}   (token_collected_at set)
   │ store token with DPAPI        │                                     │
   │ WS client.hello(token) ──────▶│ welcome; station.changed ──────────▶│ card turns "Available"
```

Verified in Phase 1 with the server integration tests (`stations-devices.test.ts`) and an end-to-end
browser run against the Admin UI (register → live pending panel → approve → token once → WS online →
disconnect → offline).

## Reservations (0.32.0; reworked in 0.33.4)

A reservation books one or more PCs for a start time. Each PC has a hold: `held` (waits for the
customer), `checked_in` (the customer sat down) or `released` (the tolerance passed, or cancelled).
A hold matters only inside its **window**: from `remindAt` (`startsAt - remindMinutes`) until
`windowEndsAt` (`startsAt + toleranceMinutes`). Before the window the PC is free for anyone, its
`StationSummary.reservation` is `null`, and a session started on it does not touch the booking.

| Method | Path                         | Body / result                                                                                                                                                                                                                |
| ------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/reservations?from&to`      | `{items: ReservationSummary[]}`; open bookings plus the ones of the last 3 h / next 36 h by default.                                                                                                                         |
| POST   | `/reservations`              | `{stationIds, startsAt, customerName, customerId?, phone?, notes?, toleranceMinutes?, remindMinutes?}` → `201`. `409 reservation_overlap` (`codes`) when a PC is kept by another booking at that time.                       |
| PATCH  | `/reservations/:id`          | Any of `startsAt`, `stationIds` (replaces the PCs still waiting; a checked-in PC stays), `customerId` (nullable), `customerName`, `phone`, `notes`, `toleranceMinutes`, `remindMinutes`. `409` when finished or overlapping. |
| POST   | `/reservations/:id/check-in` | `{stationIds?}` → `{reservation, checkedIn: stationId[]}`. Marks as arrived the waiting PCs that already run a session; PCs without a session are left waiting (start them with `reservationId`).                            |
| POST   | `/reservations/:id/cancel`   | Frees the PCs. `409` when already finished.                                                                                                                                                                                  |

`POST /sessions` on a PC inside a booking's window:

- `reservationId` (the booked customer arrived; also accepted **before** the window for an early
  arrival) uses up that PC's hold. `409 reservation_mismatch` when that reservation does not keep the PC.
- the same `customerId` as the booking uses up the hold without a question (inside the window only).
- `ignoreReservation: true` starts the session for someone else; the booking **keeps** its PC.
- none of these → `409 reservation_conflict` with `{reservationId, customerName, startsAt, windowEndsAt, toleranceMinutes}`.

Settings: `reservations.tolerance_minutes` (default 5), `reservations.reminder_minutes` (default 10).
Live event: `reservation.changed` (no payload).

## Stock on a PC's bill (0.33.4)

`POST /sessions/:id/orders` (on the bill), accepting a PC order on the bill and `POST /client/orders`
answer `409 out_of_stock` with `{code: 'INSUFFICIENT_STOCK', productId, productName, availableMilli,
requestedMilli}` when a product that may not go below zero is asked beyond what is free: its stock
minus what already waits on the bills (accepted, unsold orders). The stock moves when the bill is
paid; ending or collecting a session never fails on the stock of its order lines.

## Internet access codes (0.34.0, migration 0057)

A package ("Internet 1 orë") is a product with `kind: 'internet_access'` (`ProductSummary.kind`;
`GET /products?kind=standard|internet_access`). Its stock is the number of its unused codes: it
is tracked, never negative, sold by the piece, has no variants and is not on the PC menu.

| Route                           | Permission        | Body / query                                                                                             | Result                                                                                                                 |
| ------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /internet-access/packages` | `products.view`   | —                                                                                                        | `{items: [{product, availableCodes, soldCodes, lastLoadedAt, lastSoldAt}]}`                                            |
| `POST /internet-access/check`   | `products.manage` | `{codes[]}`                                                                                              | `{fresh, waiting[], soldBefore[]}` — nothing is stored                                                                 |
| `POST /internet-access/load`    | `products.manage` | `{productId \| package{name, sellingPriceCents, categoryId?, lowAtCodes=10}, codes[], allowSoldBefore?}` | `{added, batchId, created, fresh, waiting[], soldBefore[], package}`; `201` when the package was created               |
| `GET /internet-access/codes`    | `products.manage` | `?productId&status=available\|sold&q&page&pageSize≤500`                                                  | `{items, total, page, pageSize}`; unused codes in the order they will be sold, sold ones with receipt, time and seller |
| `POST /internet-access/remove`  | `products.manage` | `{productId, ids[] \| batchId \| all: true, reason}`                                                     | `{removed, package}`; only unused codes, `409 ACCESS_CODES_NONE_UNUSED` when there are none                            |

Codes are 4–64 visible characters, case-sensitive, at most 5000 per request. A code that already
waits to be sold (in any package) is never loaded twice — it is reported in `waiting[]`. A code
that was sold before is loaded only with `allowSoldBefore: true`. A package is created together
with its first load (`package{…}`), never with `POST /products`; a second package with the same
name is refused (`409 ACCESS_PACKAGE_EXISTS`).

**Selling.** `POST /sales` and `POST /sales/:id/complete` must carry `accessCodes: true` — "this
till shows the codes it is given" — when the sale holds a package, else `409
ACCESS_CODES_NOT_SHOWN` and nothing is sold. Each unit takes the oldest unused code inside the
sale's transaction (`SELECT … FOR UPDATE SKIP LOCKED`), and the codes come back on the line:
`SaleDetail.items[].accessCodes: string[]` (also on `GET /sales/:id`, the receipt and a reprint).
The same `clientRequestId` answers with the same sale and codes. Whole units only (`400
ACCESS_CODES_WHOLE`), never offline (`400 OFFLINE_ACCESS_CODES`), too few codes → `409
INSUFFICIENT_STOCK`. A parked sale takes no code until it is completed. A refund returns the
money; the code stays sold and the stock does not go back up.

**Refused for a package.** `POST /products/:id/stock` and purchases (`409 INTERNET_ACCESS_STOCK`);
staff purchases, the PC menu and a PC's bill (`409 INTERNET_ACCESS_TILL_ONLY`); changing what makes
it a package on `PATCH /products/:id` (`409 INTERNET_ACCESS_SHAPE`). `DELETE /products/:id`
archives a package that has codes.

Audit: `internet_access.codes.loaded`, `internet_access.codes.removed`, and `accessCodes: n` on
`sale.completed`. The codes themselves are never written to the audit log. Stock movements:
`codes_loaded`, `codes_removed`, `sale`.

## Spoken time warnings (0.35.0)

The customer PC says the expiry warnings aloud. Nothing new is sent at the time of a warning
except two fields on commands that already existed:

- `message.show` of a time warning carries `announce: {minutes}` next to `text` and
  `durationSeconds`. The PC shows the text as before and says the minutes. A message typed at the
  desk has no `announce` and is not spoken. A warning is sent only while its minutes are true: a mark that
  was passed more than half a minute ago (a session that began with less time, a resume or an
  extension near the end, a server restart) is skipped.
- `session.end` carries `reason: 'expired'` when the time ran out (the PC says "time is up"); a
  session ended by staff has no `reason`.

What is played is decided on the PC from `display.voice` (`ClientDisplayConfig`, sent in the
welcome and in every `server.display`):

```json
{
  "enabled": true,
  "language": "sq",
  "volume": 100,
  "chime": true,
  "custom": { "5": "/api/v1/files/voice/<24 hex>.mp3" }
}
```

A slot is the minutes left (`"5"`, `"1"` … as in `stations.expiry_warning_minutes`) or `"up"`. For
a slot the PC plays the chime (when on), then the owner's recording from `custom`, else the
built-in voice in `language` (15, 10, 5, 1 and `up`), else nothing more. A recording that cannot be
played falls through to the built-in voice. A client older than 0.35.0 ignores all of this; a
server older than 0.35.0 sends no `voice` and the PC stays silent.

| Route                        | Permission        | Body / query                                                         | Result                                                |
| ---------------------------- | ----------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `PUT /client/voice/:slot`    | `settings.manage` | raw audio (MP3, WAV, OGG, M4A; ≤ 2 MB), `?name=` the file's own name | `{custom}` — the whole `client.voice_custom` map      |
| `DELETE /client/voice/:slot` | `settings.manage` | —                                                                    | `{custom}`                                            |
| `GET /files/voice/:name`     | public            | —                                                                    | the recording; random immutable names, cached forever |

The format is sniffed from the bytes (`400` with `details.code: VOICE_FORMAT` otherwise, `413`
above 2 MB, `409 VOICE_TOO_MANY` beyond 12 recordings). Settings: `client.voice_enabled`,
`client.voice_language` (`sq` \| `en`), `client.voice_volume` (0–100), `client.voice_chime`,
`client.voice_custom` (slot → `{file, name}`, written by the two routes above). The files live in
`<dataDir>/uploads/voice` and, like every upload, go into every backup and come back with a restore.

## Session bills: pay at the end, pay any time, one receipt (0.36.0, migrations 0060–0061)

A session's bill no longer has to be settled in one step.

**What a session owes** — every `SessionSummary` carries it, so no screen recomputes it:

- `dueCents` — time still to pay right now. A paid (prepaid) session: the minutes added "to pay at
  the end". Pay at the end: the reserved amount while it runs, the amount fixed at the end
  afterwards. Open time: the running amount minus what was paid while it ran. 0 once paid, and 0
  for a cancelled session.
- `openOrdersCents` — the products on its bill (as before). What the desk asks for is
  `dueCents + openOrdersCents`.
- `advanceCents` (open time: paid while it runs on) and `unpaidSeconds` (a paid session: how many
  of its last seconds were added to pay at the end).
- `awaitingPayment` — the session ended and something is still owed: unpaid time, or products. A
  cancelled session with products on its bill waits too. `GET /sessions?awaitingPayment=true`,
  `POST /sessions/collect-all` and `POST /stations/:id/collect-all` use the same rule.
- `StationSummary.activeSession` gains `customerId` and `dueCents`; `awaitingPayment` of a station
  counts a paid session that ended with unpaid minutes.

**Minutes to pay at the end**

- `POST /sessions/:id/extend` — `later: true` on a paid session: no sale, the minutes join the
  bill (`dueCents`). `customerId` sets the session's registered customer with the request (pay
  later and the balance need one).
- `POST /sessions/bulk-minutes` — `later: true` for the whole batch; `customerId` names who pays a
  batch with `credit` / `wallet` tenders (each paid PC still gets its own receipt; the sessions
  keep their own customers). Each applied PC reports `priceCents` (paid now) and `laterCents`.
- When the session's time runs out, all of it is owed. Stopped earlier, only the time used beyond
  the paid part is owed — `unpaidTimeDueCents` in `@likapcs/shared`, without free minutes and
  minimums — and nothing when it stopped inside the paid time. `POST /sessions/:id/end` takes it
  with `payments` (one receipt with the products) or leaves it waiting; `stoppedSecondsAgo` is
  honoured for it. `POST /sessions/:id/remove-time` gives the unpaid minutes back first.

**The customer of a session**

- `PATCH /sessions/:id/customer` `{ customerId | null, customerName? }` (`stations.control`) —
  sets, changes or clears who sits there, for a running session and for an ended one whose bill
  waits (409 afterwards). The products waiting on the bill follow the customer.
- `GET /sessions/open-bills?customerId=` — the customer's sessions that run or wait, each with the
  products on its bill, and `totalCents`. Since 0.40.0 the products are one row per time a product
  was put on the bill (`items[{ name, quantityMilli, lineTotalCents, addedAt }]`, oldest first),
  no longer one row per product.

**One receipt for several PCs, at any time**

- `POST /sessions/pay/quote` `{ sessionIds, stopOpen }` →
  `{ asOf, bills[], skipped[], timeCents, ordersCents, totalCents }`. Changes nothing. Each bill
  lists its products oldest first: `items[{ name, quantityMilli, lineTotalCents, addedAt }]`
  (`addedAt` since 0.40.0).
- `POST /sessions/pay`
  `{ sessionIds, stopOpen = true, customerId?, discountCents?, payments, asOf?, clientRequestId? }`
  → `{ payment, bills[], skipped[], totalCents }`. One transaction, one sale with a line per PC
  and the products of each:
  - paid session — its added minutes and its products; it runs on;
  - pay at the end, running — the whole reserved amount; from then on it is a paid session
    (`billingMode` becomes `prepaid`) until its time is up;
  - open time, running — with `stopOpen` it is stopped at `asOf` and billed in full; without, the
    time so far is paid (`advanceCents`) and it runs on, the rest is owed at the end. Such a
    session can no longer be cancelled;
  - ended, waiting — its bill.

  A session that owes nothing is in `skipped`; when nothing at all is owed: 409 `nothing_due`.
  `discountCents` comes off the time and is spread over the PCs by their share (`pos.discount`).
  `asOf` is the quote's instant (never the future, at most ten minutes back), so the amount shown
  is the amount billed. `payment` is null when only open-time sessions that owed nothing were
  stopped.

- `GET /sessions/by-sale/:saleId/receipt` (`stations.control`) — the receipt of the sale that was
  just paid; 404 for a sale without a PC on it.

**A bill that owes nothing** — time that cost nothing (inside the free minutes, or all paid while
it ran) with no product on the bill — is closed when the session ends: `billedAt` is set, there is
no sale, no receipt of 0.00 and nothing waits at the desk.

**Free minutes** — `freeMinutes` (0–60) on a pricing rule and in the terms of a session: a session
no longer than that costs nothing; past it the whole time is charged. Applied by
`priceForSeconds` (open time, pay at the end stopped early), never by a prepaid quote.

**Internet bar** — `GET /internet-access/packages` marks the packages shown on the quick bar
(`inBar`, at most four); `PUT /internet-access/bar` `{ productIds }` (`products.manage`) chooses
them (setting `pos.internet_bar`; empty = the first packages by themselves).

## Offers: products and PC minutes at one price (0.36.0, migration 0062)

An offer is a recipe kept by the server: some products, some PC minutes, one price
("Coca-Cola + 60 min" for 3.00). Selling it writes ordinary sale lines.

0.36.1 (no migration): the offer says what is in stock for it, what one sale of it earns and what
it has sold so far; the till sells it with one click, without a PC — the minutes wait at the desk
as paid time for any PC.

**Managing offers**

- `GET /offers` (`pos.sell` or `products.view`; `?active=true` for the till; 0.37.0
  `?money=false`: `profit` and `sold` come as null and are not worked out — the till and the
  Stations page ask this way) → `{ items: OfferSummary[] }`. An `OfferSummary` has `id`, `name`, `priceCents`, `minutes`,
  `isActive`, `items[]` (`productId`, `name`, `quantityMilli`, `unitCode`, `unitPriceCents` — what
  one unit costs outside the offer right now —, `available`, `imageUrl`), `productsCents` (its
  products outside the offer; PC time is not counted, its price depends on the PC) and
  `available` (every product of it can be sold right now).
- 0.36.1 — each item also has `stockMilli` (null when the product does not count its stock),
  `stockLimited` (counted and not allowed below zero: the till never sells past it), `taxRateBp`
  and `unitCostMills` (what one unit costs to buy: the average purchase cost, else the product's
  purchase cost; 0 when none is recorded). The offer also has `stockUnits`, `profit` and `sold`;
  the last two are null for a user with neither `products.manage` nor `reports.view`:
  - `stockUnits` — how many times the stock covers it now (the product that runs out first
    decides); null when none of its products counts its stock.
  - `profit` — what ONE sale earns: `{ netCents, vatCents, costCents, profitCents, missingCost[] }`.
    The price is shared among the products and the PC time as a sale shares it; the VAT is taken
    out of each share at its own rate (PC time at the business default); `costCents` is what the
    products cost to buy (PC time costs nothing); `profitCents = netCents − costCents`.
    `missingCost` names the products with no purchase cost: the profit counts them as free.
  - `sold` — `{ count, revenueCents, profitCents }` from the sale lines of the offer: `count` is
    how many were sold and not refunded whole; `revenueCents` is what was paid after sale
    discounts and refunds; `profitCents` is that without VAT, less the cost booked on the lines
    (goods a refund put back on the shelf are taken off).
- `POST /offers/preview` (`products.manage`) `{ priceCents?, minutes?, items? }` — the offer in the
  form, before it is saved → `{ items, productsCents, timeCents, stockUnits, profit }`
  (`timeCents`: what the minutes cost outside the offer right now; 0 without a price rule).
  Nothing is written. 404 for a product that does not exist.
- `POST /offers`, `PUT /offers/:id` (`products.manage`) take the whole offer:
  `{ name, priceCents, minutes, items: [{ productId, quantityMilli }], isActive }`. At least one
  product or some minutes; at most ten products, each once; ordinary products only
  (400 `OFFER_PRODUCT_KIND` for an internet access package).
- `PATCH /offers/:id` `{ isActive }` takes it off the till or puts it back; `DELETE /offers/:id`
  removes it (sales made with it keep its name).

**Selling an offer** — `POST /sales` takes, among its items, `{ offerId, stationId?, holderName? }`:

- The server replaces the item with one line per product of the offer and, when the offer has
  minutes, one PC-time line for `stationId` — or, without a PC, for `holderName` (answered with a
  PIN in `claimPins`, as for PC time sold at the till). Each line carries
  `offer: { id, name, group }`; a receipt shows the lines of one `group` as one row
  (`receiptRows` in `@likapcs/shared`; since 0.36.1 the same offer bought several times with the
  same content is one row with its count).
- 0.36.1 — `{ offerId }` alone, with neither a PC nor a name, is what the till sends (one item
  per unit sold). The minutes become a paid time credit for ANY PC, without a PIN: no PC starts,
  `claimPins` and `offerStarts` are absent. The credit carries the offer's name and, when the
  sale has a customer, the customer's name. `GET /time-credits[?stationId=]` lists it with
  `stationId: null`, `holderName` (null without a customer) and `offerName`; the desk uses it as
  any credit — `POST /sessions { stationId, billingMode: "prepaid", minutes, creditId }` starts a
  PC with it and `POST /sessions/:id/extend { minutes, creditId }` adds it to a running paid or
  pay-at-the-end session. Nothing is charged again. It cannot be claimed at a PC (no PIN).
- The lines together cost `priceCents`, shared by what each costs outside the offer. A customer's
  default discount and a discount on the whole sale apply on top, as for any line.
- After the sale is committed the minutes are given to the PC: a free PC starts a prepaid session
  with them, a running prepaid or pay-at-the-end session is extended. The answer lists what
  happened in `offerStarts[]`: `{ stationId, stationCode, minutes, result, reason }` with `result`
  `started`, `extended` or `kept`. `kept`: the minutes stay a paid credit of that PC and the desk
  starts them at Stations — the cashier has no `stations.control` (`reason: "permission"`), the PC
  runs on open time, is reserved, or the start failed (`reason` is the message).
- Refused: an offer that is off the till (409 `OFFER_INACTIVE`), without content (409
  `OFFER_EMPTY`) or deleted (404); an offer on a staff purchase (`STAFF_ITEMS`); a parked sale
  with an offer (409 `OFFER_NOT_PARKABLE`). A product of the offer that is out of stock fails the
  whole sale, as it would on its own.
- A sale with an offer needs the server: the Admin does not queue it offline, does not park it
  and does not put it on a PC's bill.

## The time of each product on a PC's bill (0.40.0, migration 0065)

A product a playing customer takes is paid later, with the PC's bill. So that the desk can say at
what time each product was taken (and look at the camera recording of that minute), the moment is
carried everywhere the bill is read. It is the moment the desk put the product on the bill: when
it added it (`POST /sessions/:id/orders`), or when it accepted what the customer sent from the PC
(`POST /orders/:id/accept`) — not when the customer sent it, and not when the bill was paid.

- **`StationOrder`** (`GET /orders`, `GET /orders/:id`, the `order.changed` event) — new
  `fromDevice: boolean`: `true` when the customer sent the order from the PC, `false` when the desk
  added the products. With the existing `decidedAt` and `decidedByName` this says when, how and by
  whom. `GET /orders?sessionId=<id>&limit=200` is the whole bill of one session: `accepted` orders
  are still to pay, `paid` / `billed` ones are settled (`receiptNo` names the receipt).
- **`POST /sessions/pay/quote`** and **`GET /sessions/open-bills`** — `addedAt` on every product
  (see above).
- **`SaleItemSummary.addedAt`** (`string | null`, in `SaleDetail` and `ReceiptData`) — on the lines
  of a sale that came from a PC's bill; `null` on PC time, on products sold at the till and on an
  order paid in the step it was added. A receipt prints it under the product; `receiptRows` hands
  it on as `ReceiptRow.addedAt`. Bills paid before 0.40.0 get it from the migration where the line
  can be told for certain.
- `formatTimeOnDay(value, reference)` in `@likapcs/shared` writes it: `14:05` on the calendar day
  of `reference` (today on a screen, the receipt's date on a receipt), `21.11 23:40` on another
  day, `31.12.2025 23:40` in another year; `timeOnDayParts` gives the day and the time apart.

The PC's own screen is unchanged: `server.order` carries what it carried.

## Memberships and customer cards (0.42.0, migration 0066)

The owner defines levels (Standard, Premium, VIP …). A level has a price and a duration and gives
up to three things: its own price for an hour at a PC, a percentage off products at the till, one
free internet code a day. A customer gets a level by a sale at the till or by hand, and every
customer has a card number that a barcode scanner reads. The server decides every price; a client
only shows what the server says. Error codes are in `error.details.code`.

### Levels

| Route                          | Permission                                         | Body → answer                                                                  |
| ------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /membership-types`        | `customers.view`, `pos.sell` or `stations.control` | `{ items: MembershipTypeSummary[] }`; `?active=true` = only the levels on sale |
| `POST /membership-types`       | `pricing.manage`                                   | `MembershipTypeRequest` → `201 MembershipTypeSummary`                          |
| `PATCH /membership-types/:id`  | `pricing.manage`                                   | any of its fields → `MembershipTypeSummary`                                    |
| `DELETE /membership-types/:id` | `pricing.manage`                                   | `204`; `409 MEMBERSHIP_TYPE_IN_USE` once anybody got it                        |

`MembershipTypeRequest`: `name` (1–40, unique: `409 MEMBERSHIP_NAME_TAKEN`), `color` (`#rrggbb`),
`priceCents` (tax included; 0 = free), `durationCount` × `durationUnit` (`day` / `month` / `year`,
ten years at most), `pcRateCentsPerHour` (`null` = none), `productDiscountBp` (0 = none),
`wifiProductId` (`null` = none; must be an internet access package: `400 MEMBER_WIFI_NOT_INTERNET`),
`isActive`, `sortOrder`. `isActive: false` = not sold any more, holders keep it. A level is a price
list, hence `pricing.manage` — a cashier (`customers.manage`) cannot make or change one. Changing a
level changes it for everyone who holds it; `activeMembers` counts them.

### The period

It starts today (the shop's day, `locale.timezone`) and `until` is its **last valid day**:
1 month from 12 December ends on 11 January, 28 days on 8 January (`membershipEndDate`,
`membershipPeriod` in `@likapcs/shared`). The same level bought again while it is valid is added to
its end; another level starts today and replaces the old one; a level held without an end cannot be
sold again (`409 MEMBERSHIP_NO_END`).

### The customer

`CustomerSummary` gains `membershipTypeId`, `membershipSince`, `cardNumber`, `membershipExpired`
and **`member`** — the membership as it counts today, `null` without a level or after its last day:
`{ typeId, name, color, until, daysLeft, pcRateCentsPerHour, productDiscountBp, wifiProductId,
wifiProductName, wifiUsedToday }`. `membership` is the level's name (the free text of older
versions when no level is set: a label that gives nothing).

| Route                                     | Permission         | What it does                                                                           |
| ----------------------------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| `GET /customers/card/:code`               | `customers.view`   | the customer of a scanned card (the card number, or the customer code); `404` = nobody |
| `POST /customers/:id/card`                | `customers.manage` | a new card number (a lost card); the old number finds nobody                           |
| `GET /customers/:id/memberships`          | `customers.view`   | `{ items: CustomerMembershipEntry[] }`, newest first; `cancelledAt` = refunded         |
| `POST /customers/:id/membership/wifi`     | `pos.sell`         | today's free internet code as a sale of its own (one line at 0.00) → `201 SaleDetail`  |
| `POST /customers`, `PATCH /customers/:id` | `customers.manage` | `membershipTypeId` sets the level by hand, see below                                   |

By hand: `membershipTypeId` gives the level from today up to `membershipUntil` — the level's own
duration when that is left out, no end when it is `null`; `membershipTypeId: null` takes it away.
It needs `pricing.manage` as well: `403 MEMBERSHIP_BY_HAND` otherwise (a cashier sells levels, he
does not give them). A request that leaves the level as it is passes with `customers.manage` alone.

`cardNumber` is ten digits: `20`, seven digits, a Luhn check digit (`isCustomerCardNumber`,
`formatCardNumber` → `2012 345 670`). It is drawn as Code 128; `code128Modules` in `@likapcs/shared`
gives the bars (pairs of digits in set C: ten digits take 90 modules, plus the quiet zones).

### At the till (`POST /sales`)

- **A membership** is an item `{ membershipTypeId, discountCents? }`: the level's price, one a sale
  (`MEMBERSHIP_ONE_PER_SALE`), to the sale's customer (`MEMBERSHIP_NEEDS_CUSTOMER`), of a level on
  sale (`MEMBERSHIP_TYPE_INACTIVE`). The customer has the level once the sale is paid; a refund of
  the line takes it back. Not in a staff purchase (`STAFF_ITEMS`), an offline sale
  (`OFFLINE_ITEMS`), a PC's bill, or a parked sale (`409 MEMBERSHIP_NOT_PARKABLE`).
- **The level's percentage** comes off every product line of a member's sale, line by line — not
  off PC time, typed items, the membership line, the lines of an offer or the free code. A line
  with a discount of its own keeps only that; a discount typed on the sale switches the level's off.
  The customer's own `discountBp` counts only while his level gives no percentage (never both).
  The percentage is the one of the level the customer holds when the sale is made: a level bought
  in a sale counts from the next sale.
- **The free internet code** is an item `{ productId, quantityMilli: 1000, memberWifi: true }` at
  0.00: only the package the customer's level gives (`MEMBER_WIFI_NOT_MEMBER`,
  `MEMBER_WIFI_OTHER_PRODUCT`), one unit (`MEMBER_WIFI_ONE`), once a shop day
  (`409 MEMBER_WIFI_USED`). The code is taken from the package's codes like a sold one and comes
  back in `items[].accessCodes`. More codes the same day are ordinary lines, paid (with the
  percentage).
- `GET /sales/time-quote?minutes=&customerId=` — PC time sold at the till is priced for the sale's
  customer.

### At the PCs

A member pays his level's price for an hour, **never more than the price of the moment** (a cheaper
rule wins, and then nothing is marked as a member price).

- `POST /sessions/quote` and `POST /sessions` take `customerId`. `SessionQuoteResponse.member` is
  `{ typeId, typeName, rateCentsPerHour, normalRateCentsPerHour }` when the quote is at a member
  price, else `null`. **Packages:** a member pays the lower of the package's price and its minutes
  at his price — `priceCents` is what he pays, `package.priceCents` the package's own price.
- `SessionSummary.memberRate` (same shape) while a session runs at a member price. Every minute
  added later, open time, and time paid at the end follow it.
- `PATCH /sessions/:id/customer` — a customer put on a running PC changes its price for the time
  that is not paid yet; taken off, the hourly price goes back and what was already agreed is not
  raised. Time that is paid never changes.
- `POST /sessions/pay/quote` and `POST /sessions/pay` take `customerId` (who pays). **One** PC
  without a customer of its own is counted at the payer's price, so a card shown only at the desk
  still counts; several PCs on one receipt are each at their own customer's price.
  `PaySessionsQuote.bills[].member` says which bills are at a member price.
- The gaming PC: `GET /client/request-options` lists minutes and packages at the price of the
  member signed in at that PC (or of its session's customer).
- Products put on a PC's bill are not discounted by the level; the percentage is for the till.

### Backups

Levels, cards, the history and the free-code grants are in every backup (both formats) and come
back with a restore; a factory reset removes them with the customers.
