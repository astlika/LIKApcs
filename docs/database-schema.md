# LIKApcs — Database schema

PostgreSQL 17 (≥ 14 works). The schema is created exclusively by the SQL files in
`database/migrations/`, applied in order by the server (`LIKAPCS_AUTO_MIGRATE=true`) or manually with
`node dist/cli.js migrate`. Migrations are **forward-only**: to undo something, write a new migration.

| Rule                                                                  | Why                                                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| One file = one transaction                                            | A failed migration leaves the database exactly as it was                                              |
| `schema_migrations(version, name, checksum, applied_at, duration_ms)` | Every applied file's SHA-256 is recorded; an edited historical file aborts startup with a clear error |
| `pg_advisory_lock` during migration                                   | Two server processes starting together cannot both migrate                                            |
| `text` + `CHECK` instead of `ENUM`                                    | New values are a plain `ALTER TABLE … DROP/ADD CONSTRAINT`, visible in dumps                          |
| `set_updated_at()` trigger                                            | `updated_at` is maintained by the database, not by application code                                   |

Conventions: `uuid` primary keys (`bigserial` for append-only logs), `*_cents BIGINT` money,
`*_milli BIGINT` quantities, `*_bp INTEGER` percentages (basis points), `timestamptz` everywhere.

## Migration map

| File                                   | Domain                    | Tables                                                                                                                                                                                                                                                                         |
| -------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0001_core.sql`                        | Identity & system         | roles, permissions, role_permissions, users, user_roles, user_sessions, audit_logs, settings, application_versions, update_history, backup_history                                                                                                                             |
| `0002_stations.sql`                    | Gaming PCs                | stations, station_devices, station_heartbeats, station_connection_logs                                                                                                                                                                                                         |
| `0003_catalog_inventory.sql`           | Catalogue & stock         | tax_categories, categories, suppliers, units_of_measure, products, product_barcodes, inventory_movements, stock_counts, stock_count_items                                                                                                                                      |
| `0004_customers_cash.sql`              | Customers, cash, expenses | customers, customer_ledger, cash_registers, cash_shifts, cash_movements, expense_categories, expenses                                                                                                                                                                          |
| `0005_sales.sql`                       | Sales                     | document_sequences, sales, sale_items, payments, refunds, refund_items, invoices, print_jobs                                                                                                                                                                                   |
| `0006_purchasing.sql`                  | Purchasing                | purchases, purchase_items, purchase_receipts, purchase_receipt_items, purchase_payments, purchase_returns, purchase_return_items                                                                                                                                               |
| `0007_gaming.sql`                      | Gaming sessions           | pricing_rules, gaming_packages, gaming_sessions, session_events (+ FK `sale_items.gaming_session_id`)                                                                                                                                                                          |
| `0008_session_billing_terms.sql`       | Gaming sessions           | `gaming_sessions.billing_terms` (frozen pricing terms snapshot) and `gaming_sessions.client_request_id` (idempotent start)                                                                                                                                                     |
| `0009_cash_register_defaults.sql`      | Cash register             | seeds _Main register_ and the `customer` document sequence; partial indexes on `payments/sales/expenses.shift_id` and open (non-voided) expenses                                                                                                                               |
| `0010_invoices_printing.sql`           | Invoices & printing       | `invoices.status/billing_email/notes/due_at/voided_*`, the `invoices_one_live_per_sale` partial unique index, `invoices.*` permissions, `printing.*` settings                                                                                                                  |
| `0011_product_images_staff_unlock.sql` | Pictures & staff unlock   | `products.image_path` (file name under `<dataDir>/uploads/products`), `stations.maintenance_until/by/by_name` (staff maintenance grant), permission `stations.unlock` (owner/admin/manager), setting `stations.maintenance_minutes` (15), `security.min_password_length` 8 → 4 |

All 33 tables required by the specification exist (plus supporting tables such as `user_sessions`,
`station_connection_logs`, `document_sequences`, `customer_ledger`, `print_jobs`). Services exist
for identity/stations (Phase 1), pricing/sessions (Phase 3), catalogue/inventory/sales (Phase 5),
cash register/expenses/customers/reports (Phase 6) and purchasing, backups, updates and invoices
(Phase 7).

## Entity overview

```
roles ──< role_permissions >── permissions          settings (key → jsonb value)
  │                                                   audit_logs (append-only)
  └──< user_roles >── users ──< user_sessions

stations ──< station_devices ──< station_heartbeats
    │             └──< station_connection_logs
    └──< gaming_sessions ──< session_events
              │   └── pricing_rules / gaming_packages (snapshotted into the session)
              └── sale (sale_items.gaming_session_id)

categories / suppliers / tax_categories / units_of_measure ── products ──< product_barcodes
products ──< inventory_movements (every stock change, with stock_after)
products ──< stock_count_items >── stock_counts

customers ──< customer_ledger
cash_registers ──< cash_shifts ──< cash_movements
                        └──< sales / payments / refunds / expenses (shift_id)

sales ──< sale_items          purchases ──< purchase_items
sales ──< payments            purchases ──< purchase_receipts ──< purchase_receipt_items
sales ──< refunds ──< refund_items        purchases ──< purchase_payments
sales ──  invoices            purchases ──< purchase_returns ──< purchase_return_items
```

## Key tables in detail

### Identity (0001)

- **users** — `username` (unique, case-insensitive), `password_hash` (`scrypt$N$r$p$salt$hash`),
  `is_active`, `must_change_password`, `failed_login_attempts`, `locked_until`, `last_login_at`.
- **roles / permissions / role_permissions** — the six system roles are seeded by the migration with
  their permission sets; `roles.rank` (owner 0 … cashier/inventory/accountant 30) drives "who may
  manage whom".
- **user_sessions** — `token_hash` (SHA-256 of the bearer token), `expires_at`, `revoked_at`,
  `client_app`, `ip_address`.
- **audit_logs** — `actor_user_id` / `actor_device_id` / `actor_label`, `action` (dotted, e.g.
  `auth.login_failed`), `entity_type` + `entity_id`, `details jsonb`, `severity` (info/warning/critical).
- **settings** — key/value (`jsonb`); the schema of every key is defined once in
  `packages/shared/src/settings.ts` and validated on write. Only `PUBLIC_SETTING_KEYS` are readable
  without authentication (business name, language, currency, time zone).
- **application_versions / update_history / backup_history** — reserved for Phases 6–7
  (`signature` column exists so updates can be verified, not just downloaded over HTTPS).

### Stations (0002)

- **stations** — `number` (unique, 1–999) → `code` (`PC 03`), `name`, `zone`, `is_enabled`, `notes`;
  `maintenance_until/by/by_name` (0011) hold a live staff unlock — status `maintenance` while
  `maintenance_until` is in the future, cleared by expiry, lock or session start.
- **station_devices** — one physical PC. `machine_id` (unique, from the client), `status`
  pending/approved/revoked/rejected, `token_hash`, `registration_secret_hash` (proves the poller is
  the PC that registered), `token_collected_at` (token delivered exactly once), `approved_by`,
  `revoked_by`, `last_seen_at`, `last_ip`. A partial unique index guarantees **at most one approved
  device per station**.
- **station_heartbeats** — append-only load samples of the PCs (`metrics jsonb`, `locked`,
  `session_id`). Nothing reads them back. Since 0.37.0 a connected PC leaves one when something
  about it changes and otherwise every five minutes (before: every 10 seconds); rows older than 7
  days are deleted a minute after start-up and every 6 hours. A restore does not bring the rows of
  an archive back. What "last seen" shows is `station_devices.last_seen_at`, written when the PC's
  state changes, once a minute while it stays connected, and when it disconnects.
- **station_connection_logs** — connected / disconnected / replaced / rejected / timeout / error
  events shown in the station detail dialog.

### Catalogue & inventory (0003)

- **products** — `selling_price_cents`, `purchase_cost_cents` (last), `average_cost_cents` (moving
  average, used for COGS snapshots), `stock_milli`, `min_stock_milli`, `allow_negative_stock`,
  `track_stock`, `tax_category_id`, `unit_code`, `image_path` (0011 — immutable file name of the
  product picture in `<dataDir>/uploads/products`; the file itself is not stored in the database).
  `image_thumb_path` / `image_thumb_of` (0063) — the small copy of that picture for tiles and
  lists, see _Speed on a small main PC_.
- **product_barcodes** — many barcodes per product (unique globally), `quantity_milli` for pack/case
  barcodes (a 6-pack barcode sells 6.000 units).
- **inventory_movements** — every change with `movement_type` (purchase_receipt, purchase_return,
  sale, sale_return, adjustment, stock_count, damaged, expired, missing, transfer, initial), signed `quantity_milli_delta`, `stock_after_milli`,
  `unit_cost_cents`, and a `reference_type/id` back to the document.
- **stock_counts / stock_count_items** — physical counts with expected vs counted and the
  adjustment movement they produced.

### Customers, cash & expenses (0004)

- **customers** — membership, `wallet_balance_cents`, `loyalty_points`, `discount_bp`, credit
  (`credit_enabled`, `credit_limit_cents`, `balance_due_cents`); **customer_ledger** is the
  append-only money trail behind wallet/credit.
- **cash_registers / cash_shifts / cash_movements** — one open shift per register (partial unique
  index); shift stores `opening_cents`, `expected_cash_cents`, `counted_cash_cents`,
  `difference_cents` (filled at close, inside the closing transaction). `cash_movements` is the
  signed drawer ledger (`movement_type` opening / sale / refund / deposit / withdrawal / expense /
  correction, `reason`, `reference_type` + `reference_id` back to the sale, refund or expense); it is
  written only by the server services, never from an API body. `payments.shift_id` and `sales.shift_id` link
  every tender (cash or not) to the shift that was open when it was taken.
- **expenses** — `category_code`, `amount_cents`, `payment_method`, optional `shift_id` (cash paid
  from the drawer), void with reason (`voided_at`, `void_reason`); voiding a drawer expense writes a
  `correction` movement into the same shift, which therefore must still be open.
- **customers** — `code` (`C-000001`, …, from `document_sequences`), `status` active / blocked /
  archived; archiving keeps all sales and session links.

### Sales (0005)

- **document_sequences** — gap-free numbering per document type/period (`receipt_no`, `refund_no`,
  `invoice_no`), incremented inside the completing transaction.
- **sales** — `status` suspended/completed/partially_refunded/refunded/void, `subtotal_cents`,
  `discount_cents`, `tax_cents`, `total_cents`, `paid_cents`, `change_cents`, `refunded_cents`,
  `client_request_id` (idempotency), `shift_id`, `cashier_user_id`.
- **sale_items** — snapshots: `description`, `unit_price_cents`, `tax_rate_bp`, `cost_cents`
  (COGS for the whole line, from the product's average cost at sale time), `quantity_milli`,
  optional `gaming_session_id`. `added_at` (0065): when a product that stood on a PC's bill was put
  on that bill — NULL on every other line (see "The time of a product on a PC's bill" below).
- **payments** — `kind` sale/refund/wallet_topup/customer_payment/session_deposit, `method`
  cash/card/bank_transfer/wallet/credit/other, `amount_cents`, `shift_id`.
- **refunds / refund_items** — partial or full, `restock` flag, `authorized_by`.
- **invoices** (0005 + 0010) — one A4 document per completed sale: `invoice_no` (`F-<year>-NNNNNN`
  from `document_sequences`), `sale_id`, optional `customer_id`, buyer snapshot (`billing_name`,
  `billing_tax_id`, `billing_address`, `billing_email`), `notes`, `due_at`, `status` issued/void with
  `voided_at/by` + `void_reason`, `print_count`/`last_printed_at`. The partial unique index
  `invoices_one_live_per_sale` allows a single `issued` invoice per sale; voided invoices keep their
  number.
- **print_jobs** — one row per rendered document (`document_type` receipt/invoice/…, `document_id`,
  `is_reprint`, `printed_by`, `status`); it is the print audit trail, not a spooler — printing itself
  happens in the Admin app.

How the POS (Phase 5) uses these tables: a completed sale is written in **one transaction** — the
`sales` row, its `sale_items` (price, tax rate and cost snapshotted from the product), one `payments`
row per tender, one `inventory_movements` row (`sale`) per stocked product with `stock_after_milli`,
the products' `stock_milli` update and the `R-<year>-NNNNNN` number from `document_sequences`.
Products are locked `FOR UPDATE` in id order so two tills cannot oversell the last unit. Suspended
(parked) sales only hold the `sales`/`sale_items` rows (`status='suspended'`, no number, no stock,
no payment) until they are completed or voided. Refunds add `refunds`/`refund_items`, a negative
`payments` row (`kind='refund'`), a `sale_return` movement when `restock` is set, and move the sale
to `partially_refunded` / `refunded`. SKUs come from `document_sequences` (`kind='sku'`).

### Purchasing (0006)

- **purchases** (`status` draft/ordered/partially_received/received/cancelled, `payment_status`,
  `total_cents`, `paid_cents`) → **purchase_items** (ordered vs received quantity, unit cost) →
  **purchase_receipts / purchase_receipt_items** (each goods receipt creates inventory movements and
  updates average cost) → **purchase_payments** (supplier payments) → **purchase_returns**.

### Gaming (0007)

- **pricing_rules** — hourly `rate_cents_per_hour` with `days_of_week`, `start_time/end_time`,
  `billing_increment_minutes`, `minimum_charge_cents`, `minimum_minutes`, `rounding_mode/increment`,
  `priority`, happy-hour flag, validity dates, optional `station_id` (NULL = all).
- **gaming_packages** — fixed-duration prepaid bundles (`duration_minutes`, `price_cents`), per
  station list / day / time window.
- **gaming_sessions** — `billing_mode` prepaid/postpaid, `status` active/paused/completed/cancelled/
  expired, `rate_cents_per_hour` snapshot, `planned_seconds`, `started_at`, `ends_at` (authoritative
  expiry for prepaid), `paused_at`, `total_paused_seconds`, `billable_seconds`, `final_price_cents`,
  `sale_id` + `billed_at` (**exactly-once billing**: the Phase 3 billing transaction locks the session
  row and refuses to bill when `billed_at` is already set), `transferred_from_id`, `version`.
  A partial unique index allows **one live (active/paused) session per station**.
- **session_events** — start/pause/resume/extend/transfer/stop/expire/lock/unlock… with
  `command_id UNIQUE` as the idempotency key for remote commands.

#### Session billing (Phase 3, implemented in `apps/likapcs-server/src/services/sessions.ts`)

- The pricing rule in force when a session starts is resolved once (station-specific beats global,
  then `priority`, then newest) and its terms are **frozen** into `gaming_sessions.billing_terms`
  (`0008`). Later rule edits never change a running session's price. With no matching rule the
  session is tracked at a zero rate and the Admin warns before starting.
- **Prepaid**: the sale (`sales.source = 'gaming'`, one `sale_items` line with
  `gaming_session_id`, `payments.kind = 'sale'`) is written in the same transaction that creates the
  session; `sale_id`/`billed_at` are set immediately. Extensions create an additional sale. A retry
  with the same `client_request_id` returns the existing session instead of starting a second one.
- **Postpaid**: billed exactly once at the end — the row is locked `FOR UPDATE`, the update is
  guarded by `billed_at IS NULL`, and a second end attempt is rejected with 409. Discounts require
  `pos.discount` and are recorded as a `discount_applied` event plus `sales.discount_authorized_by`.
- Billable seconds = wall clock minus paused time (`total_paused_seconds`, including a pause still
  open at `paused_at`), rounded up to `billing_increment_minutes`, with `minimum_minutes`,
  `minimum_charge_cents` and `rounding_mode/increment` applied by the shared `@likapcs/shared`
  billing module (unit-tested; the Admin uses the same functions for live estimates).
- Expiry is decided by the server clock (`ends_at`), recorded with `ended_at = ends_at` even when the
  1-second ticker notices late; pausing a prepaid session shifts `ends_at` by the paused duration.
  A PC that stays offline longer than `stations.session_grace_seconds` pauses the session
  back-dated to the disconnect instant (`grace_started`/`grace_ended` events).
- Receipt numbers come from `document_sequences` (`R-<year>-000001`, atomic
  `INSERT … ON CONFLICT DO UPDATE … RETURNING`). `shift_id` stays NULL until the cash-shift module
  (Phase 5) attaches sessions to open shifts.

### Internet access codes (0057)

- **products.kind** — `standard` or `internet_access`. A package must be tracked, never negative,
  unit `pc`, no parent and not on the PC menu (`products_internet_access_shape`).
- **internet_access_codes** — one row per code: `product_id`, `code` (case-sensitive), `batch_id`
  (one paste = one batch), `status` (`available` / `sold`), `created_by/at`, and — once sold —
  `sale_id`, `sale_item_id`, `sold_by`, `sold_at`. A code waits to be sold in one place only
  (partial unique index on `code` where `status = 'available'`).
- Triggers: a sold code cannot be changed or deleted; codes belong to a package only; the stock
  of a package and the number of its unused codes must be equal when a transaction ends
  (`internet_access_stock_matches_codes`).
- **inventory_movements.movement_type** gains `codes_loaded` and `codes_removed`.

### Session bills in parts (0058–0061)

- **0058** turned the stored `client.widget_hide_in_games` off once (0.35.1); **0059** turns it back
  on once (0.35.3): with the widget left on the screen, games in exclusive fullscreen minimized.
- The columns below come with **0060** and **0061** (0.36.0).
- **gaming_sessions.unpaid_cents / unpaid_seconds** — a paid session's minutes that were added "to
  pay at the end": the last `unpaid_seconds` of `planned_seconds`, worth `unpaid_cents`. They are
  not part of `quoted_price_cents` (which stays "what was paid") and join it once paid.
- **gaming_sessions.paid_cents** — an open-time session that was paid while it runs: the money
  taken so far for its time; the final bill takes it off.
- **pricing_rules.free_minutes** (0–60) — "up to N minutes free"; snapshotted into
  `gaming_sessions.billing_terms`.
- **gaming_sessions_billed_once** now reads `sale_id IS NULL OR billed_at IS NOT NULL`: a bill
  that owes nothing is billed without a sale.
- A sale can hold the lines of several sessions (`sale_items.gaming_session_id` per line); each of
  those sessions points to it with `sale_id`.

### Offers (0062)

- **offers** — products and PC minutes sold together at one price: `name` (1–80 characters),
  `price_cents` (for all of it, tax included), `minutes` (0–1440; 0 = products only), `is_active`
  (false = not on the till), `created_by`, `created_at`, `updated_at`.
- **offer_items** — the products of an offer: `offer_id`, `product_id` (primary key together: a
  product is in an offer once), `quantity_milli`, `sort_order`. Both references cascade.
- **sale_items.offer_id / offer_name / offer_group** — an offer is a recipe, not a product: a sale
  holds one ordinary line per product of the offer and one PC-time line, so stock, cost, tax, the
  time credit, refunds and reports treat them as any other line. Each such line remembers the
  offer: `offer_name` as it was at the sale, `offer_group` (1, 2, … within the sale: the lines of
  one sold offer share it) and `offer_id` (set to NULL when the offer is deleted — the name stays).
  `sale_items_offer_whole`: name and group are set together.
- The lines of one group together cost the offer's price: it is shared among them by what each
  costs outside the offer (largest remainder), and a share that does not divide by the quantity
  is written as a unit price rounded up with the few cents too many as the line's discount.
- 0.36.1 (no migration) — the minutes of an offer sold at the till without a PC and without a
  name are a **time_credits** row with `station_id` NULL and `pin_hash` NULL: paid time for any
  PC that only the desk can give (a PIN lookup needs `pin_hash`). `holder_name` is the sale's
  customer, or NULL. Its offer is read through `sale_item_id` → `sale_items.offer_name`.
- 0.36.1 — what an offer has sold is not stored: it is summed from the `sale_items` that carry
  its `offer_id` (completed and refunded sales), with `refund_items` taken off. Deleting an offer
  sets `offer_id` to NULL on those lines, so its figures go with it; the sales themselves stay.

### Speed on a small main PC (0063)

0.37.0 changes no rule of the business; it makes the questions the open screens ask all day cost
the same after a year of history as on the first day.

- **gaming_sessions** — three indexes:
  - `gaming_sessions_station_awaiting_idx (station_id)`, partial: ended sessions whose bill still
    waits (`status IN ('expired', 'completed')` and unbilled end-pay / open time, or prepaid with
    `unpaid_cents > 0`). The Stations list asks this for every PC, and the list of sessions
    waiting for their money starts from it. The predicate must stay word for word the one in
    `STATION_SELECT` (`services/stations.ts`), or the planner stops using the index.
  - `gaming_sessions_station_last_customer_idx (station_id, ended_at DESC NULLS LAST)`, partial
    (`status IN ('expired', 'completed') AND customer_id IS NOT NULL`): the customer of a PC's
    last ended session.
  - `gaming_sessions_station_started_idx (station_id, started_at DESC)`: the sessions of one PC.
- **time_credits** — `time_credits_sale_idx (sale_id)`, partial (`sale_id IS NOT NULL`): the Sales
  list sums the PC minutes sold on each sale.
- **sales** — `sales_when_idx ((COALESCE(completed_at, created_at)) DESC)`: the order of the
  Sales list.
- **sale_items** — `sale_items_offer_idx (offer_id)`, partial: what an offer has sold.
- **products.image_thumb_path / image_thumb_of** — the small copy of the product picture (longest
  side 160 px) that tiles and lists show, and the picture (`image_path`) it was made from. The
  copy counts only while `image_thumb_of = image_path`; setting or removing the picture clears
  both. The Admin makes the copies (the server has no picture library): right after a picture is
  saved, and in the background for pictures without one. Animated GIFs get none.
- **station_heartbeats** is emptied by the migration (see the table's entry above for why it had
  grown without limit).

### The data file for an AI (0064)

0.39.0 adds no table. `0064_data_export_permission.sql` adds the permission `reports.export_all`
(category `reports`) and gives it to the `owner` and `admin` roles: «Skedar për AI» on the Reports
page writes every sale, PC session, drawer and stock movement into one file, which is far more than
`reports.export` (the CSV of one report) lets out. The file is read from the tables as they are, in
one read-only snapshot; its files live under `<data dir>/ai-file-tmp` for an hour at most and are not
in the database or in a backup. See [data-file.md](data-file.md).

### The time of a product on a PC's bill (0065)

A customer who plays takes a drink, later something to eat; the desk puts each on the PC's bill
(`station_orders`, status `accepted`, settlement `on_bill`) and the bill is paid at the end. While
it is open, the time of a product is its order's `decided_at`: the moment the desk added it, or
accepted what the customer sent from the PC (`device_id` set; `requested_at` is when it was sent).

Once the bill is paid the products are lines of the sale, and a sale has one time — the payment's.
`0065_sale_item_added_at.sql` adds **`sale_items.added_at`** (`timestamptz`, nullable), written:

- by a session payment (`SessionsService.recordSale`) on every product line taken from the bill —
  `COALESCE(decided_at, requested_at)` of the line's order;
- by `POST /orders/:id/pay`, when an order that stood on the bill is paid on its own at the desk.

It stays NULL on PC-time lines, on products sold at the till, and on an order paid in the very step
it was added or accepted — there the time of the sale is the time of the product.

The migration also fills the lines of bills paid before 0.40.0 from the orders their sale settled
(`station_orders.sale_id`): the n-th line of a product on a PC's part of the sale is the n-th order
line of that product, taken only when the quantities agree. A line without such a pair keeps NULL.

### Memberships and customer cards (0066)

0.42.0. The owner defines the levels (Standard, Premium, VIP …); a customer holds one for a time
and gets what it gives. Every customer has a card number that a barcode scanner reads.

- **`shop_today()`** — the shop's own calendar day (`settings` → `locale.timezone`, UTC when the
  zone is unknown). A membership counts up to and including its last day there; the free internet
  code is one per such day.
- **membership_types** — a level: `name` (unique, case and outer spaces ignored), `color`
  (`#rrggbb`), `price_cents` (tax included, 0 = free), `duration_count` × `duration_unit`
  (`day` / `month` / `year`), and what it gives: `pc_rate_cents_per_hour` (an hour at a PC; NULL =
  none), `product_discount_bp` (off products at the till; 0 = none), `wifi_product_id` (the
  internet package of which a member gets one free code a day; NULL = none). `is_active = false`:
  not sold any more, holders keep it. What a level gives is read from this row when it is needed,
  so changing a level changes it for everyone who holds it.
- **customers** gains `membership_type_id`, `membership_since` and `card_number`. With the older
  `membership_until` (the last valid day; NULL = no end) they say what counts now; the older
  `membership` text keeps the level's name (it is what lists and exports already showed).
  `card_number` is unique, digits only, `NOT NULL` with the default `new_customer_card_number()`:
  ten digits — `20`, seven random digits, a Luhn check digit. It is not the customer code: a lost
  card gets a new number and the old one finds nobody. The migration gives a number to every
  customer there is, with the unique index created first so that each number is looked up and not
  searched for (200,000 customers: about 12 s).
- **customer_memberships** — one row every time a customer got a level: `source` `sale` (with
  `sale_id`, `sale_item_id`, `price_cents`) or `manual` (the customer form), `type_name` as it was
  called then, `starts_on`, `ends_on` (NULL = no end), and `previous` — what the customer had
  before the row. A refund of the sale line sets `cancelled_at` / `cancelled_by` and puts
  `previous` back, unless the customer got something else in between.
- **membership_wifi_grants** — the free code of a member: `customer_id`, `day`, the `sale_id` /
  `sale_item_id` that carries the code; `UNIQUE (customer_id, day)` is what makes it one a day.
- Nothing is added to `sales`, `sale_items` or `gaming_sessions`. A membership sold is a sale line
  without a product (its text is `Anëtarësi <level> → <last day>`, `Membership …` in English), tied to its row by
  `customer_memberships.sale_item_id`; the free code is a product line at 0.00. A session that runs
  at a member's price has it in its frozen terms: `billing_terms.rateCentsPerHour` is the member's
  price, `billing_terms.baseRateCentsPerHour` the price everyone pays and `billing_terms.member`
  (`typeId`, `typeName`) says whose level it was.

A backup holds all of it (the tables are read as they are); a factory reset empties the three
tables and the customers.

## Operations

```bash
# apply pending migrations / show status
pnpm db:migrate
pnpm db:status

# in a deployed server
node dist/cli.js migrate
node dist/cli.js migrate:status
node dist/cli.js create-admin        # recovery: create or repair an owner account
```

Backups (Phase 6) use `pg_dump` custom format written to `LIKAPCS_BACKUP_DIR` (outside the install
directory). Restore requires an administrator login and an explicit confirmation in the Admin app.
