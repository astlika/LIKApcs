## [Unreleased]

## [0.45.0] - 2027-01-01

### Added

- **Keyboard shortcuts, on screen.** Press `?` anywhere in the Admin (outside text fields) to open an overlay listing every shortcut — the command palette (`Ctrl K`), `F9` Stations ↔ POS, fullscreen, dialog Enter, the stations help set and more, grouped by where they work. The overlay reuses the app's own help strings, so it cannot drift from the bindings; Albanian and English.
- **Error toasts that tell you what to do.** Every failed request now shows the same toast in Albanian and English: for network problems, that the server did not answer — with the two checks worth making (is the main PC on? is the network connection up?); for server errors (5xx), the server's own message plus the request id (`#…`) so support can find the exact error in the server log; for expected failures (4xx), the server's message as-is (it already says what is wrong).

### Changed

- **Faster admin.** All countdowns (session timers, reservations, badges…) tick from one shared clock instead of one interval per timer; station tiles are memoized. `station.changed` events patch the stations board in place instead of refetching the whole board. Every route except login, setup and the dashboard is a separate chunk (first paint downloads less code); the Albanian and English dictionaries are read through flattened lookup maps.
- **Security.** All `pnpm audit` findings were resolved — 74 → 0, including the 2 critical ones: zod 3 → 4, tar 7 → 8, transitive-dependency overrides, lockfile refreshed. No behavior changes.
- **Internal cleanup.** The 5,127-line shared `dto.ts` was split into domain modules (`dto/common`, `dto/sessions`, `dto/sales`, `dto/pos`, `dto/operations`, `dto/stations`); the public import surface is unchanged (a compatibility barrel re-exports everything).
- **CI and release gates.** The release workflow now refuses to publish unless the full test suite and migration validation pass, and CI also runs on the work branch.

### Fixed

- **PC time sold without a PC works again.** Selling minutes at the till without choosing a PC (the cashier line, “the rule for every PC”) crashed with a 500: resolving the pricing terms looked up the PC’s group with an empty station id (`invalid input syntax for type uuid: ""`). The group lookup now only happens when there is a PC; the same sale had been broken for rules, packages and offers since 0.44.0 introduced group-aware pricing, and the release gate added in this version would have blocked publishing it.
- **A PATCH no longer rewrites the fields you never sent.** In zod 4 `.partial()` keeps each field’s `.default()`, so every partial body parsed with defaults filled in: a station got re-enabled by an unrelated edit, a customer lost his own discount and credit limit to a status change, an offer album got switched back on by a name edit, and the ads’ “Nothing to update” guard never saw an empty body. All shared PATCH schemas now build from the fields themselves (`patchOf`), keeping zod 3 semantics: absent stays absent, explicit `null` still clears a value.
- **The stations board no longer forgets the view you picked.** The View ▼ layout (grid, list, compact, detailed) used to snap back after leaving the page (e.g. to the till) and coming back: the account preference was re-applied from a stale cache on every remount. The account copy is now refreshed when saved, and this PC seeds from it only when it has no stored choice yet.
- **Everything you set on the stations board now survives a restart.** The status filter, the group filter, “group by group” and showing archived PCs are stored per installation alongside the icon size, so the board opens exactly the way you left it.
- **Integration tests are deterministic again.** The PC→PC move tests shared one database without clearing the device-online mock between assertions (and one left a session running on the shared PC), so the count assertions and the following starts failed depending on what had run before. The mock is cleared before the move is checked and the booking test frees its PC afterwards.

## [0.44.1] - 2026-12-31

### Fixed

- **The stations list no longer disappears after 0.44.0.** The station query joined `station_groups` with the same alias (`g`) used for `gaming_sessions`, so PostgreSQL rejected it (`table name "g" specified more than once`) and every screen that lists PCs — the stations board/map, POS, reports and sessions — came back empty. The groups join is now aliased `sg`. The query has been verified against a database migrated through 0075 with PCs both in a group and without one.
- PCs without a group appear as before (the group join stays a left join; ungrouped PCs render in their own section / filter as “No group”).

## [0.44.0] - 2026-12-31

### Added

- **PC-to-PC move.** A running session can be dragged from its PC onto a free PC on the stations map (or armed from the command palette with `?move=<stationId>`): the session row itself moves — remaining minutes, the running bill, products on it, the customer, pause state — and the new PC is sent `session.start`. The old PC locks with a move notice on its lock screen; pending requests on it are settled as transferred. The target must be enabled, unarchived, free, approved and online; a booking keeping the target PC refuses the move unless the booked customer is the one moving. Hover quick actions on tiles (start / add time / pay) and an “expiring ≤ 5 min” legend filter ship alongside. Manual (admin) only.
- **Managed PC groups replace the free-text zone.** Settings › Stations › “PC groups”: a name, a color, an icon and a sort order. A PC belongs to at most one group (station form, detail or edit dialog). The map draws a colored pin per group, filters by group and groups its cards under a colored header (click to select them all, checkbox per group); the same filter exists for every station view. The group shows on the PC card line and in the detail dialog. Existing zones were migrated into groups automatically (case-insensitive, trimmed; first spelling wins).
- **Pricing per group.** Hourly rules and prepaid packages can now apply to **all PCs**, **one group** or **specific PCs** (rules) / selected PCs (packages). Selection priority is PC-specific → group → global, before rule priority. Packages likewise: a group package is sold on every PC of the group.
- **Price ladder (“graduated pricing”).** A rule can price with absolute breakpoints instead of an hourly rate — e.g. up to 6 min 0.10, up to 15 min 0.25, up to 30 min 0.45, up to 60 min 0.80 — with the hourly rate applying past the last breakpoint. Free minutes and the minimum charge still apply. Breakpoints are edited by the owner in Pricing › rule (the “Price ladder” model) with a live preview. Ladder rules can be a group rule, so a VIP or fixed group can have its own ladder.
- **Reports by group.** Gaming report shows sessions, minutes and revenue per group next to the by-station breakdown (the ungrouped PCs are their own row).

### Changed

- Station lists, the map, Pricing and Reports understand groups end to end. The zone select in the filter bar became the group filter; the zone text field is gone from the station form (existing zones kept on the row, unused).
- Billing terms (`billing_terms`) now snapshot `tiers` with the rest of the frozen terms, so an in-flight session keeps its price when a ladder rule changes.
- Migration 0075 creates `station_groups`, links `stations.group_id`, migrates zones → groups, adds `pricing_rules.group_id`/`rate_mode`, `gaming_packages.group_id` and the `pricing_tiers` table. Backups taken after this migration require this version or newer.
- The `station.groups.changed` admin event keeps every open Admin screen in sync when a group changes.

Known: physical Windows verification of the move note on the lock screen and of drag & drop is outstanding; integration tests run in CI only.

## [0.43.0] - 2026-12-29

### Added

- **Resolution tiers for the Admin app.** The maximized desktop window now adapts to the monitor it runs on, starting with the two most common laptop/desktop sizes.
  - **Compact tier (1366×768 and similarly short screens)** via `@media (max-width: 1366px), (max-height: 800px)`: sidebar 236→200 px (collapsed 68→60 px), top bar 56→46 px, base type 14→13 px, tighter content gutters and vertical rhythm, denser buttons, inputs, tables, pagination, cards, stats, navigation and page headers, and slightly smaller POS pay button. Dense tables, POS and station screens stay fully usable on low-resolution displays.
  - **Base tier (1920×1080)** is the design's native canvas and renders as before; its metrics are now explicit tokens (`--font-base`, `--content-pad`, `--content-gap`), alongside the existing `--sidebar-w` / `--topbar-h` tokens. Layout-only change — no API or behavior changes across the 22 screens.
  - On compact screens the sidebar starts **collapsed** (icon rail) when the user has not set an explicit preference; an existing preference is always respected.
  - 2K (2560×1440) and 4K (3840×2160) tiers are planned for a later update.
## [0.42.18] - 2026-11-11

### Changed

- Enables the per-product promotion option to disallow a discount on sales that create debt, including mixed cash and credit. PC orders keep their agreed regular/promotion prices and policy, and receipts record the price charged. Existing orders preserve their original pricing terms.
- Phone POS and the main PC billing dialogs calculate the alternative credit price. Automatic integration tests cover cash, mixed credit, individual PC orders, session bills and bulk receipt allocation.
- Known limitation: stopping a PC with credit from the phone is not yet verified for product bills and may reject the payment; use PC admin for that checkout. Test with non-production transactions first and verify receipt, debt and cash balances. Physical devices have not been tested.
- Migration 0074 records the amount charged for an order separately from its original quote. Backups after this migration require this version or newer. Update the main PC first.

## [0.42.17] - 2026-11-11

### Changed

- Phone and tablet: expense description precedes amount; quick links to cash, expenses and stock respect view permissions. Home data is fetched only for permitted sections.
- Admin debt filters include historical due-date extensions and settled or written-off debts; grouped results retain the selected filter. An extension filter reflects recorded audit history, not necessarily the current direction of the last change.
- Migration 0073 preserves regular price and credit-discount policy snapshots on newly created PC orders; existing orders retain their agreed price. The discount restriction on credit is still **disabled**: it does not yet cover all PC checkout paths and must not be relied on. Backups after migration require this version or newer.
- Update the main PC first, then clients. Physical Windows, Android devices, payments and gaming have not been verified in person.

## [0.42.16] - 2026-11-11

### Changed

- Adds groundwork for product promotion eligibility on credit. **The option remains disabled and the server refuses to activate it:** PC-order and session billing coverage is not complete. Existing promotions remain usable on credit as before; do not rely on this version to cancel a discount for debt.
- Migration 0072 stores a future eligibility flag, with backwards-compatible defaults. Backups made after the migration require this version or newer. Update the main PC first. Physical Windows, payment devices and in-game behavior remain unverified.

## [0.42.15] - 2026-11-11

### Changed

- Puts the frequent PC actions first, adds an Enter shortcut for a single matching product and a link to configure quick PC products. Low-stock products have a direct alert and filter; discounts remain manageable from each product.
- Grouped customer debts now correctly filter overdue and due-today invoices and preserve the selected filter when opening a customer. Wake commands for selected or all PCs ask for confirmation; group CS2 is available in the actions menu. Wake signals do not guarantee a PC started.
- The cash page links current outstanding customer debts and ended PC bills beside the existing shift cash and sales-by-source breakdown. These are current balances, not necessarily debts incurred in the shift. More than 50 PC bills are not summed.
- Existing shift totals distinguish retail, gaming and mixed sales, but do not allocate mixed sales into separate product and time amounts. Update the main PC before clients. Physical Windows, payments and in-game behavior remain unverified.

## [0.42.14] - 2026-11-11

### Changed

- Session ad controls are organized into collapsible sections, with an optional one-click square, uncropped image preset. Discount percentage visibility, size and color can be adjusted separately; the displayed percentage is calculated from the actual prices. Preview remains live.
- Physical Windows and in-game behavior remain unverified; exclusive fullscreen games may cover the overlay.

## [0.42.13] - 2026-11-11

### Changed

- Session product advertisements have a live designer for position, image dimensions and fit, colours, alignment, text sizes, old price and discount visibility. The preview and client use the same card; legacy settings keep their previous size. Existing products and their active discounts can be previewed.
- Ads remain a click-through overlay; exclusive fullscreen games may cover them. Physical Windows and in-game testing remain outstanding. Update the main PC, then gaming clients.

## [0.42.12] - 2026-11-11

### Changed

- Product rows have a visible discount control to create, edit or remove a chosen active or planned discount, including removal of an older ad-linked promotion. A discount may be scheduled with an end time or left open until manually stopped. The server enforces a single non-overlapping price period and preserves existing order and offline-sale snapshots.
- Migration 0071 permits discounts without an end date. Backups made after this migration require this version or newer. Update the main PC before gaming clients; physical Windows and in-game testing remain outstanding.

## [0.42.11] - 2026-11-11

### Added

- Product discount scheduling with price or percentage, start and end, editing, stopping, below-cost warning and an option to hide the product advertisement after expiry. Migration 0070 stores discount history; backups containing it require this version or newer.
- Catalogue, POS, PC orders and ads use the server's active product price. Online sales and updated clients reject stale displayed prices; existing PC orders and offline sales retain their agreed snapshots. Existing ad promotions must be removed before scheduling a separate product discount.
- The customer display and updated clients hide stale advertisement feeds after a scheduling boundary or prolonged disconnection. Update the main PC first, then every client. Physical Windows, second-monitor and in-game display behavior still requires verification.

## [0.42.10] - 2026-11-11

### Added

- An opt-in experimental right-side session promotion using active, in-stock product ads from existing ad albums. Shows product image, name and current/old prices with size, rotation, background and label options; hides on disconnection or stale feed. It is a separate click-through window, not a guarantee over exclusive fullscreen games. Requires physical Windows/CS2 verification. Product selection and schedules use the existing Ads page. Placement, per-station configuration, custom duration per ad, animation and extra image controls are not yet implemented.
- A local plain-background removal preview and PNG download in the product editor; original image is unchanged. This is a simple edge-colour method, not AI, and can remove parts of a product. GIF and some cross-origin images cannot be processed. Physical Windows download remains unverified.

### Changed

- Client screen settings collapse the countdown section and keep the Settings save/discard controls sticky while scrolling.

### Changed

- The session preview can drag the widget to a normalized position within the screen work area; station-specific corner overrides remain in effect. Selecting a corner resets the custom position. Updated clients are required; physical Windows and fullscreen-game positioning still needs verification.
- Hide zero-valued widget payments and expose positive advances for open sessions. Quiet designs show positive paid and due time separately; compact legacy designs may show the due amount instead of the paid amount when both exist. Time credits with no recorded price cannot be assigned an invented payment amount. Product details and a complete session total are still not included in the quiet designs.

## [0.42.9] - 2026-11-11

### Added

- Four initial transparent countdown designs with seconds and labelled time payments. Product details and a complete session total are not yet included; the displayed amount is for time only. Notices, maintenance and order updates use the existing card. Physical Windows display and game testing remain outstanding.

## [0.42.8] - 2026-11-11

### Changed

- Debt reminder settings now include independent cash-register visibility, overdue/today/upcoming filters, exclusions, ascending/descending sorting, minimum balance, overdue and result limits, refresh interval, direction, hover pause, optional due date/customer code/debt count, separator, text weight, strip style and custom text colour. Existing saved 0.42.7 preferences are filled with compatible defaults. Only authorised staff can read the reminders. A filtered amount is the total open balance per customer, not necessarily the amount due on the earliest date.

## [0.42.7] - 2026-11-11

### Added

- Optional staff-only debt reminders on the station board, POS and cash register. Settings control selection and order of customers, due window, overdue items, fields, motion, size and colours. The amount is the customer's total open balance and the date is the earliest open due date. Existing default debt term and individual due-date controls remain available. Reminders update by polling (up to 15 seconds while visible), not by payment acknowledgment; customer permission is required. Configuration is off by default.
- Configurable quick-product buttons and a direct station action for adding products to an active session. Recent customer choices are kept only in this app session for the same staff account and server.

### Fixed

- Product selections on a PC bill no longer disappear when the product search changes. Active prepaid sessions now correctly add products to the bill instead of requesting immediate payment.

### Changed

- Keyboard editor reloads the authoritative policy before editing and offers “block all” with individually selectable exceptions. Concurrent saves are pushed in order, and a reconnect welcome cannot overwrite a newer keyboard push. The Windows keyboard hook uses its own message loop to avoid UI-thread stalls. Policies still apply only to active sessions, offline PCs receive them on reconnect, and raw-input games and Windows secure shortcuts may bypass the hook. Physical Windows/game testing is still required; a saved policy is not an acknowledgment that the PC applied it.

## [0.42.6] - 2026-11-11

### Added

- Separate physical and phone membership card designs, with templates, colours, optional logo and background, and drag/size controls for text and logo. The barcode stays on a protected high-contrast panel. Global designs are stored in settings; optional level-specific overrides use migration 0069 and are included in backups. A backup made with this migration requires the new server version.
- Staff can select a customer in LIKApcs Phone and create a 1080 × 1920 card image. The Android implementation saves to Pictures/LIKApcs on Android 10+; web browsers use native sharing when available or a download fallback. Phone is a staff app, not a customer self-service app. Android APK saving, real scanners and printing remain to be checked on physical devices.

## [0.42.5] - 2026-11-11

### Changed

- Every PC awakened from the desk receives a CS2 launch request when the updated client reconnects, without a session or maintenance unlock. The short-lived request expires after 30 minutes. The locked client shows a waiting message for at least 30 seconds, continues checking every five seconds, and reports a startup/check error; Steam launch is retried after a launch error. It dismisses the message once the CS2 process is detected: process detection does **not** prove the game has finished loading or reached the menu. Windows and Steam/CS2 need real-PC testing.
- Wake-on-LAN now reports failure if all UDP sends fail, and bulk wake continues and reports failed PCs. Sending a packet does not prove the PC received it or started; BIOS, network and Windows settings still matter.
- Migration 0068 adds an expiring wake queue; backups from 0.42.5 require 0.42.5 or newer. Update the main PC first, then all clients. Older clients cannot automatically launch CS2 on wake until updated and reconnected.

## [0.42.4] - 2026-11-11

### Changed

- CS2 is requested without starting a session, timer or maintenance grant and without changing the client lock state, including during paused sessions. Update the main PC first, then every gaming PC; the new server rejects older clients for this command. The previous server may still grant maintenance, so do not use this command until the server is upgraded. Steam acceptance does not guarantee the game launched. The existing always-on-top focus guard is best-effort: fullscreen games and Windows behavior must be verified on a physical PC before relying on the lock.

## [0.42.3] - 2026-11-11

### Added

- **Windows volume for one or several PCs.** Select stations, right-click and choose «Volumi»; choose 0–100% or «Pa zë» and apply. The client changes the default Windows multimedia output, not only LIKApcs. Results name offline PCs and failures. The customer may change the volume afterwards. A successful request means Windows accepted the change, not that speakers are working.
- **Block selected physical keys for one or several PCs.** Right-click and choose «Blloko tastet». Select physical positions in the keyboard picture, set an immediate or delayed block independently for each key, and save. The delay is counted from saving, not from session start. Policies are stored per station, included in backups and sent when a PC reconnects. Only active sessions are affected; the lock screen and maintenance remain usable. Saving one design to several PCs replaces their individual selections. The Windows hook cannot block Ctrl+Alt+Delete; some games, anti-cheat software or hardware may bypass a low-level hook, and shortcuts involving blocked keys may not work during play.
- **Local maintenance unlock.** The quiet «zhbllokim» link next to «admin» opens with this PC's local administrator name and password, even offline. It starts no session and automatically locks after 15 minutes, on restart, or on a server lock / authoritative reconnect. The default login is shared and publicly known: change it on each PC. Ctrl+Alt+A still opens the admin settings login, and Ctrl+Alt+S opens settings.
- **Open CS2 from the station menu.** Select one or several online PCs and choose «Hap CS2». Steam receives the fixed application ID 730: no arbitrary executable or arguments are accepted. An active session continues; a paused session is refused. Without a session a normal time-limited, unbilled maintenance grant opens the PC. The dialog warns that this is free, and reports each failed / offline PC. Windows accepting the Steam request does not prove the game started; Steam, CS2, login and any game updates remain the PC's responsibility.

### Changed

- The station right-click menu scrolls when it is taller than the screen, so its lower actions remain reachable.
- Database migration `0067_station_keyboard_policy` adds the per-station keyboard policy. Backups from 0.42.3 require 0.42.3 or newer to restore. The patch version remains compatible with 0.42.x servers: gaming PCs can update before the main PC without losing their connection. New controls still require the main PC and the client to be updated.
- The keyboard hook and system volume / game-launch APIs are Windows-specific. Windows, the actual keyboard, CS2, Steam, anti-cheat behavior and real gaming PCs have not been tested in this environment.


## [0.42.2] - 2026-11-11

### Added

- **Pause or resume several PCs at once**: select the PCs in Stations (Ctrl+A for all), right-click and choose «Pauzë» or «Vazhdo». The menu shows how many sessions are eligible. Pause targets active sessions; resume targets paused sessions. PCs without an eligible session are left unchanged. The result reports successful and failed requests; an offline PC or a missing client acknowledgement is reported separately. The existing station-control permission and individual session rules still apply.

### Fixed

- The customer search list in the «Klienti» dialog could be clipped by the scrollable dialog. The list now appears above other content and follows the field when scrolling or resizing, choosing above or below according to available space. This applies to customer pickers elsewhere too.

The two changes are in Admin; there is no migration and gaming PCs need no new functionality. The volume and keyboard controls are planned separately.

## [0.42.1] - 2026-12-12

### Added

- **A gaming PC can be taken off its server at the PC itself, with no server at all** (LIKApcs Client). A shop that put LIKApcs on a new main PC found its PCs still «I çiftuar» with the old one: the connection settings open only for staff, and the staff sign-in is checked by the very server that no longer answers. The only way out was Windows Safe Mode; reinstalling the client did not help, because the pairing is kept in the Windows Credential Manager, which an uninstall does not touch.
  - On the locked screen press **Ctrl+Alt+A** (the dialog «Admin» that staff already use) and type **the admin name and password of that PC**. They are checked on the PC before anything is sent anywhere. «Cilësimet e LIKApcs Client · Admin» opens with the connection unlocked: the address field with «Lidhu», and **«Harro çiftimin»**.
  - «Harro çiftimin» → «Po, harroje»: the PC leaves its server at once and looks for a server again («Duke kërkuar serverin LIKApcs në rrjet…»; or type the address shown in LIKApcs Admin › Stacionet e Lojërave › «Lidh një PC»). The new main PC then lists it there to be put on a station, as with a new PC.
  - A server that only got another address needs no forgetting: type the new address and «Lidhu». The PC keeps its place and connects straight away.
  - **Every PC starts with the same admin name and password; the owner has been told them.** The same panel has **«Hyrja e adminit të këtij PC-je»**: «Emri i ri», «Fjalëkalimi i ri», «Fjalëkalimi i ri përsëri», «Ruaj hyrjen e re». The sign-in is kept on that PC only (a salted hash, never the password), so it is changed on every PC. While a PC is still on the starting one, the panel says so first thing, in yellow.
  - Nothing on the lock screen or in the dialog mentions any of this, and staff accounts work as they did: every other name goes to the server as before.
  - What it opens: the client's settings with the connection unlocked, for 5 minutes, on the lock screen only. The PC stays locked and no time starts. **Whoever has this sign-in can forget the pairing, and a PC that is not paired can be closed from its settings («Mbyll LIKApcs Client»), as it always could** — which is why the starting sign-in should not stay on a PC that customers sit at.
  - Five wrong passwords in a row and the admin sign-in answers nothing for 5 minutes, also after the PC is restarted.
  - Ctrl+Alt+A now also opens on a PC that is not paired yet, and «Zhblloko» is no longer greyed out while the PC has no connection; a staff name typed then gets the sentence the dialog showed before («PC-ja ende nuk është lidhur me serverin…») and nothing is sent.
  - How it is stored, and the way back for an owner who forgot the sign-in he chose: `docs/network-protocol.md` (server pinning).

### Fixed

- **«Harro çiftimin» only took effect when the client was started the next time.** The PC deleted its credentials, but the connection that was running still held the address and the token it had been started with and connected again a second later: the Admin went on showing the PC online, and a PC whose server was gone went on calling the old address. It now leaves at once, whatever the connection was doing, and the old shop's name, PC name, wallpaper and ads leave the screen with it.
- **A server address typed on the PC could lose against the automatic search.** If the search of the network was under way at that moment, the server it found replaced the typed one; a PC waiting for approval at one server went on asking that server after another address was typed; and a paired PC went on trying its dead address, up to the sixth failure in a row, before it used the new one. The typed address now wins at once in all three cases.
- **With the old and the new main PC both switched on, a PC taken off the old one could go straight back to it**, whichever answered first. It now tries every other LIKApcs first and returns to the one it left only when nothing else answers.
- «Të harrohet çiftimi me këtë server?» is asked inside the panel, with «Po, harroje» and «Anulo», instead of in a message box of its own.
- A PC whose Windows credential store failed to answer once gave up looking for its server until the client was restarted. It now tries again a few seconds later.

Nothing changed in the server, the Admin, the phone app or the tablet (the version number only): no migration, and a PC on 0.42.1 works with a main PC on 0.42.0 and the other way round.

## [0.42.0] - 2026-12-12

### Added

- **Membership levels.** Klientët › **«Nivelet e anëtarësisë»**: the owner makes as many levels as he wants — Standard, Premium, VIP, any name — each with a colour, a **price**, **how long it lasts** (days, months or years: 28 days, 1 month, 1 year …) and **what it gives the customer**:
  - **his own price for an hour at a PC** (e.g. 0,70 € instead of 1,00 €);
  - **a percentage off products** at the till;
  - **one free internet code a day** (the owner picks which internet package).
- Any of the three can be left out. **«Në shitje»** switched off: the level is not sold any more, whoever holds it keeps it until it runs out. Changing a level changes it for everybody who holds it. A level somebody has had cannot be deleted — it is switched off instead. Levels are made and changed by the owner, the administrator and the manager (whoever may set prices); a cashier cannot.
- **Selling a level at the till.** Arka › **«Anëtarësi»** (the card button above the cart) opens **«Shit anëtarësi»**: pick the customer — or scan his card — and the level. It goes into the sale as a line and is paid like anything else (cash, balance, debt, with other products on the same receipt); the receipt reads «Anëtarësi Standard → 08.01.2027». The window says until when it will count before it is sold.
  - It starts **today** and the date shown is its **last valid day**: 1 month bought on 12 December counts up to and including 11 January.
  - **The same level bought again while it still counts is added to its end** (no day is lost by renewing early). **Another level** starts today and replaces the old one.
  - **A refund of that line takes the level back** (the customer gets back what he had before).
  - One level a sale; a sale with a level in it cannot be parked.
- **A level set by hand, without a sale**: the customer form has «Niveli i anëtarësisë» and «Anëtar deri më» (empty = no end). Only the owner, the administrator and the manager can use them; for a cashier they are locked, with the reason written under them.
- **A card with a barcode for every customer.** Every customer has a card number of ten digits (the customers there already are get one with the update). The customer's window shows **«Kartela e klientit»**: a card the size of a bank card with the name of the shop, the customer's name, his level in its colour, the number and the barcode. **«Printo kartelën»** prints it at its real size (85,6 × 54 mm); **«Ruaj si foto»** saves it as a picture for the customer's phone — the scanner reads it from the screen; **«Numër i ri»** gives a new number when a card is lost, and the old card finds nobody.
- **Scanning the card** with the barcode scanner:
  - **at the till**: the customer is put on the sale, and a note says who he is, his level, until when, and what he gets. An unknown card: «Kartela … nuk u gjet.»;
  - **on «Stacionet»**: the same note, and the next PC that is opened starts with that customer;
  - **inside a PC's window** (start, add time, stop, «Paguaj», «Arkëto»): he becomes the customer of that PC and the amount follows at once.
- **What a member gets — by itself, wherever a price is counted:**
  - **At the PCs** he pays the price of his level for an hour: starting a PC, adding time, open time, pay at the end, «Paguaj» for one or several PCs, a bill that waits, PC time sold at the till, and the list of times on the gaming PC's own screen when he is signed in there. Never more than the price of the moment — a cheaper price of the day wins. The windows show it: **«Çmimi i anëtarit · VIP: 0,50 €/orë»** with the normal price struck through.
  - **A time package** costs a member the lower of two: the package's price, or its minutes at his price («3 orë» 2,50 € → 1,50 € at 0,50 €/orë; a package that is already cheaper stays as it is).
  - **A card shown only at the desk still counts**: a PC that ran without a customer takes the price of the member who pays for it; a customer put on a running PC changes the price of the time not paid yet. Time already paid never changes.
  - **At the till** every product line is cheaper by the level's percentage — «−10% anëtar» on the line, and the row «Zbritja e anëtarit · VIP 10%» above the total; the receipt shows the discount on each line. Not on PC time, on a level, or on the free code. A line with a discount typed by the cashier keeps only that one; a discount typed on the whole sale replaces the level's. The customer's own discount (the older «Zbritje %») counts only when his level gives no percentage — the two are never added up.
  - **«WiFi falas sot»**: the button appears at the till once a member whose level gives it is on the sale. One press adds the code at 0,00 €; after the payment the code is on the screen and on the receipt, like a code that was bought. Once a day; the next day the button is back. A second code the same day is sold as usual.
- **Klientët**: the column «Anëtarësia» shows the level and its last day («VIP → 11.01.2027», or «VIP · skadoi 11.12.2026»). The customer's window has **«Anëtarësia dhe kartela»**: the level, the days left, what it gives, and the history — every time he got a level, sold at the till (with the receipt) or set by hand, and what was taken back.
- **A level that ran out gives nothing**: normal prices from the next day, and it reads «skadoi» wherever the customer is shown. Selling it again starts from that day.
- **Backups** hold the levels, who has which, the history, the free codes given and every card number, in both kinds of file; a restore brings them back, and a card printed before still finds its customer. A factory reset removes them with the customers. **«Skedar për AI»**: a level sold is a line of its sale, the summary by product has one row per level, the customers list has the card number (left out with the names when customers are hidden), and the guide explains the lines (layout version `4`).

### Changed

- Products put **on a PC's bill** are not made cheaper by the level; the percentage is for the till.
- Products bought **in the same sale as a level** are at the price the customer had before it: the new level counts from the next sale.
- **A backup made by 0.42.0 is restored only by 0.42.0 or newer** (the database has new tables): update the other PC before a restore. «Backup file» now names the program's own version as the one the other PC needs — it had a version number written into the sentence, which would have been wrong from this release on.
- API: `GET / POST / PATCH / DELETE /membership-types`; `GET /customers/card/:code`, `POST /customers/:id/card`, `GET /customers/:id/memberships`, `POST /customers/:id/membership/wifi`; `CustomerSummary.member`, `.cardNumber`, `.membershipTypeId`, `.membershipSince`, `.membershipExpired`; sale items `{ membershipTypeId }` and `{ productId, memberWifi: true }`; `customerId` on `POST /sessions/quote`, `POST /sessions/pay/quote` and `GET /sales/time-quote`; `SessionQuoteResponse.member` and `.package.priceCents`, `SessionSummary.memberRate`, `PaySessionsQuote.bills[].member`. Migration `0066_memberships.sql` (tables `membership_types`, `customer_memberships`, `membership_wifi_grants`; `customers.membership_type_id`, `.membership_since`, `.card_number`). See `docs/network-protocol.md`, "Memberships and customer cards", and `docs/database-schema.md`.
- Not changed: the phone app and the tablet. The gaming PC needs no new screen — the prices it lists come from the main PC.

### Fixed

- Shitjet › «Rimburso»: the title of the window read «Rimbursim — {receipt} R-2026-000002»; it reads «Rimbursim — R-2026-000002».

## [0.41.1] - 2026-11-24

### Fixed

- **A shop that had imported its data from another program could not restore any backup.** The restore stopped at «Po kontrollohen lidhjet mes të dhënave» with the database's own sentence — `insert or update on table "import_runs" violates foreign key constraint "import_runs_backup_id_fkey"` — on every PC, also on the PC the backup was made on, with the packed file and with the JSON file alike. Nothing was changed by the failed restore. The cause: «Importo nga program tjetër» takes a safety backup first and remembers which one; the list of backups is the one thing a restore does not take from the file (it lists the files on this disk), and it was put back only after the references had been checked — so the import pointed at a backup that was not there yet. It has been so since the import was added (0.15.0). Now the list of this PC's backups goes back first; on the same PC the import keeps pointing at its safety backup, and on another PC, where that file does not exist, the import simply no longer points at one. **Backup files made before this update restore as they are** — nothing has to be made again; the PC that receives the file needs this version.
- **Restoring from the login screen of a PC that has an owner of its own failed at the very last step** (`audit_logs_actor_user_id_fkey`): the restore noted who had started it, and that account — one of the PC being restored onto — is not among the accounts in the backup. It was hidden behind the error above. The note is now written with the user name only when the account is not in the restored data.
- A backup in which a row really points at something that is not there is now refused in words that name the table and say that nothing was changed (`ARCHIVE_REFERENCES_BROKEN`), instead of the database's sentence.
- «Backup file» now says that the other PC needs LIKApcs **0.41.1** or newer (it said 0.41.0). No migration; nothing else changed in the Admin, and nothing in the gaming PC, the phone app or the tablet.

## [0.41.0] - 2026-11-23

### Added

- **«Backup file» as one JSON file.** Kopjet rezervë › **Backup file** now asks for the **kind of file**: **JSON** (`.json`) or **packed** (`.tar.gz`, the file made until now). The JSON file is one document that holds **everything** — every table row by row, and every picture, video and sound inside it — so the whole shop is one text file that can be opened and read, and that brings everything back on another PC. JSON is offered first; the choice is remembered on that PC. The name offered is `LIKApcs-backup-<date>-<time>.likapcs-backup.json`.
  - **Nothing is rounded or lost on the way.** Every value is written exactly as the database gives it (an amount stays `1.50`, an empty text stays an empty text and not "nothing", a line break inside a note stays). The finished file is read back from the disk and compared with the checksums of every table and every file before it counts as made — the same proof the packed file gets.
  - **With a password** the file is locked exactly as before and ends in `.likapcs-backup.json.enc`; without the password nothing in it can be read.
  - **Larger than the packed file**: text is not compressed, and a picture takes a third more inside JSON. On the large test database (733,000 rows in 69 tables, 242 files of 297 MB) the JSON file is 584 MB against 319 MB packed; both are made in 16 to 20 s. When a file passes 4 GB the window says that a USB stick formatted as FAT32 cannot hold it.
- **Restoring from the JSON file** works wherever a backup is restored: **«Rikthe nga kopja (backup)»** on the first screen of a new installation, the same on the login screen, and «Rikthe nga skedari» in Kopjet rezervë. The file is recognised by what is in it, not by its name — a file renamed to `kopja.json` restores as well. A file that was **cut off** (a copy to the USB that did not finish), **edited** or re-saved by another program is refused with a sentence that says so, and **nothing is changed** on the PC. Measured on the large test database: on an empty installation everything was back 36 s after the file was chosen; from the login screen, with a password and the safety copy of what was there, 59 s. After both, every table compared had the same rows as on the old PC and all 242 files the same bytes.
- **«Hap dosjen»** — the folder of the backups opens with one press. It is inside `AppData`, which Windows hides, so it could not be reached by clicking through the folders. The button is beside the folder in Kopjet rezervë and on the last screen of «Backup file», where it also selects the file just made. It is shown in the program on the main PC; on another PC, where the folder is not, the window says how to open it on the main PC (Windows + R, paste the address).
- The list of backups marks a JSON file with **«JSON»**.

### Changed

- **A JSON backup is restored only by LIKApcs 0.41.0 or newer.** An older version answers that the file is not a backup: update the other PC first. As before, no backup of either kind is restored by a program **older** than the one that made it — the PC that receives the file needs the same version or a newer one, and the window that makes the file now says so.
- The daily backup, the safety copies before a restore or a reset, and the USB transfer keep writing the packed file.
- API: `POST /backups/file {password?, format?: 'archive' | 'json'}`; `BackupSummary.format`; `GET /backups/:id/download` answers `application/json` for a JSON backup; a failed job may carry `ARCHIVE_CORRUPT`. A JSON backup is uploaded like an archive (`application/octet-stream`). No migration. See `docs/backups.md`, "JSON backup file", and `docs/network-protocol.md`.
- Not changed: the gaming PC, the phone app and the tablet.

## [0.40.0] - 2026-11-23

### Added

- **The time of every product on a PC's bill.** A customer who plays takes a drink, later something to eat, and pays at the end. Until now the bill said what he took and what it costs, not when. Each product now carries **the time it was put on the bill** — to tell the customer when he took it, and to look at the camera recording of that minute when he disputes it. It is shown:
  - **Stacionet › the PC's panel**: under «Produktet në faturë» every product on a line of its own — the time, quantity × product, who added it (or **«nga PC-ja»** when the customer ordered it from the PC), the amount — oldest first, the times in a column of their own. Under them **«Të paguara»**: what this session has paid for already. Holding the pointer on a line gives the moment to the second; for an order from the PC both when it was sent and when the desk accepted it; for a paid product also its receipt.
  - **The windows that take the money**: «Përfundo seancën», «Arkëto» of a bill that waits, «Paguaj» for one or several PCs, and the bill of a customer.
  - **The printed receipt**: under each product of the PC's bill, **«ora 14:57»**; a product of another day than the receipt's names the day too («22.11, ora 23:40»). The same on a reprint, on 80 mm and on 58 mm paper. The line of the PC's time and a product sold at the till have no such note — there the receipt's own time is the time.
  - **Shitjet › a sale**: «Shtuar te fatura e PC-së: 14:57» under the product.
  - **«Skedar për AI»**: the sale line has «Shtuar në faturën e PC-së», and the guide of the file explains it (layout version `3`).
- **Which moment it is**: when the desk put the product on the bill — added it there, or accepted what the customer ordered from the PC. Not when the bill was paid, and not when the customer pressed the button.
- **Another day shows its date.** A product taken at 23:40 and looked at after midnight reads «22.11 23:40», never a bare 23:40 that would pass for today's.
- **The list follows by itself**: a product added in this window, at another desk or from a PC appears at once, without reopening the panel.
- **Bills paid before this update** have the times too: the update takes them from the orders those bills settled, wherever the line can be told for certain; a line it cannot tell keeps no time rather than a wrong one.
- An order that stood on the bill and is paid on its own at the desk, before the session ends, keeps its time on that receipt as well.

### Changed

- «Paguaj» and the bill of a customer list the products **one per line** (they ran on in one row), and a product taken at two different times stands twice, each with its time, instead of once with the quantities added up.
- The row that sums the products of a bill reads **«Produktet në faturë»** in the panel and in the two payment windows (it read «Porositë në llogari (5)» — a count of orders above a list of products).
- API: `StationOrder.fromDevice`; `addedAt` on the products of `POST /sessions/pay/quote` and of `GET /sessions/open-bills` (now one row per order line); `SaleItemSummary.addedAt`, so also in a sale's detail and its receipt. Migration `0065_sale_item_added_at.sql` (the column `sale_items.added_at`, and the times of the bills already paid). See `docs/network-protocol.md`, "The time of each product on a PC's bill", and `docs/database-schema.md`.
- Not changed: the screen of the gaming PC, the phone app and the tablet.

## [0.39.1] - 2026-11-22

### Changed

- **«Skedar për AI»: every product with its stock, its sales and its profit.** The file did hold the stock, but only in the list of products at its very end — an AI that stops reading earlier never reached it, and with «Vetëm përmbledhjet» it was not there at all; the table by product named only what had sold; and nowhere did it say in words whether a product is in stock. Now the summary on top — which is in every file, whatever is ticked — has both:
  - **«Stoku tani sipas produktit»** (new): every active product with **«Ka stok»**, **«Stok i ulët»**, **«Pa stok»** or **«Stoku nuk ndiqet»**, the stock, the minimum, what it sold in the period, the cost, the price and the value of the stock. The products out of stock come first, then those low on stock. A product archived with goods still on the shelf is listed and marked. «Stoku nuk ndiqet» means «Ndiq stokun» is switched off on the product, so the program has no number for it.
  - **«Sipas produktit»**: now a row for **every** active product — one that did not sell stands there with zeros, so "what did X sell?" always has an answer, and so has "what does not sell?". New columns: the bills it is on, the **gross margin**, the **profit per unit**, the quantity returned, the last sale in the period, the **stock now** with its state, and a warning where sale lines have no cost (the profit then comes out too high).
  - **«Sipas kategorisë»** also gives the VAT, the cost, the gross profit and the margin of each category — the sum of its products.
  - **«Gjendja tani»** counts the products by state: in stock, low on stock, out of stock, not tracked — they add up to the active products.
  - The list of products at the end names the stock state too. Product names are in the order a person looks for them («Ç» after «C»).
- "Low stock" follows the rule of the Products page (stock not more than the minimum); the file only tells «Pa stok» apart from «Stok i ulët». Until now «Gjendja tani» counted "below the minimum" by a rule of its own.
- The layout version stated in the file is `2`. With 120 products the summaries alone grow from 0.04 MB to 0.07 MB (JSON) and from 0.03 MB to 0.05 MB (text).
- No migration. See `docs/data-file.md`, "The products".

## [0.39.0] - 2026-11-22

### Added

- **«Skedar për AI»: the whole business in one file, to ask an AI.** Admin › Raportet has the button **Skedar për AI**. It makes one file that holds everything in detail — every sale with its lines, prices, discounts, payment and cashier; every refund; every PC session with its events, the paid time, the reservations and the orders from the PCs; the till (shifts, every cash-in and cash-out with its receipt and reason, expenses); the stock (every movement of goods, the counts); purchases from suppliers; customer debts, balances and invoices; and the lists as they are now (products, offers, prices, PCs, customers, suppliers, staff). On top stand the **summaries the program calculates itself** — the totals of the period and the same by day, product, category, staff member, PC, payment method, source and hour — the figures of the Reports page, so an AI does not have to add up thousands of rows, and a short text that tells it how to read the file. The file is handed to an AI (ChatGPT, Claude, Gemini …) and questions are asked about it.
  - **The period**: today, yesterday, the last 7 days, this month, last month, everything, or two dates. The window opens on the days the Reports page shows.
  - **What goes in**: eight parts as tick boxes (all but the action log are ticked); «Vetëm përmbledhjet» leaves only the summaries, for a small file.
  - **Two formats**, either or both: **JSON** (one row per line, amounts as plain numbers) and **TXT** — readable text with the columns named once and a row as `a | b | c`, about a third smaller than the JSON; not JSON under another name. Both hold the same rows, with words instead of database names, in the language the Admin is shown in.
  - **«Fshih emrat dhe telefonat e klientëve»**, asked every time: each customer appears by code only, and no name, phone or note is in the file — also not a name typed by hand on a session, a reservation, paid time or a cash movement.
  - **Never inside**, whatever is chosen: passwords and PINs, sign-in keys, internet access codes, pictures and videos, network addresses, settings.
- **A loading bar with a percentage for both waits.** Making the file: the percentage, the step in words and the rows done out of all rows («Shitjet · 23,000 / 254,557 rreshta»), with **«Anulo»** under it — the file is given up within a moment and the choices stay. Saving each file: «Ruaj si…» writes it where it is chosen, reads the copy back and compares it with the original, with its own bar; «Shkarko» saves it to Downloads, also with a percentage.
- **A warning for a file too large for an AI.** From 1 MB on, the window says that an AI reads a limited amount of text at once and suggests a shorter period, fewer parts or the summaries alone.
- **A permission of its own**, `reports.export_all` («Skedar për AI»): the owner and the admin role have it, anyone else only when it is given under Employees. Every file made is written to the action log.
- **The file sees one moment.** Everything is read in one read-only snapshot, the summaries included, so the totals on top are exactly the sum of the rows below, and a sale made while the file is written is in neither. Every table is counted first and read afterwards; if the two numbers differ the file is not handed over. The shop keeps working meanwhile.
- The server's copy of the files is deleted when the window closes, after an hour at the latest, and when the server starts; at most three are kept. They are not part of a backup.
- Measured in the test set-up (2 processor cores; not on a shop PC) on a large test database: the whole history — 254,557 rows, of them 60,791 sales and 28,816 PC sessions — is written in 6 to 9 s (the test machine's speed varied) as 52.8 MB of JSON and 35.5 MB of text; one busy day (about 2,000 sales) in under a second as 1.9 MB and 1.2 MB; the summaries of a month alone in about a second as 0.04 MB. The bar stood still for 1.3 s at the longest. While the whole history was written, the server answered another request (the till's top bar, the product list) in under 0.1 s at the slowest. A cancel stopped the job within 0.2 s.
- API: `POST /reports/data-file`, `GET /reports/data-file/jobs/:id`, `POST /reports/data-file/:id/:format/download-ticket`, `GET /reports/data-file/:id/:format/download`, `DELETE /reports/data-file/:id`. Migration `0064_data_export_permission.sql` (the permission only; no table changes). See `docs/data-file.md` and `docs/network-protocol.md`.

## [0.38.0] - 2026-11-21

### Added

- **Backup file: everything in one file, loaded on any PC.** Admin › Kopjet rezervë has the button **Backup file**. It makes one file with everything the program has — every table (products, stock, sales, invoices, the till, customers, offers, users with their passwords, settings, the gaming PCs) and every uploaded file (product pictures, wallpapers, ad videos, voice files). Where the window can show a "save as" dialog the place is chosen first (a USB stick, another disk); the file is written there, then read back from that disk and compared with the original, byte for byte by its checksum. Elsewhere, or when the copy fails, «Shkarko skedarin» saves it as an ordinary download. The file can have a password of its own, typed twice; without one it is locked with this PC's backup password when one is set, and otherwise not locked. A running session does not stop a backup.
- **«Rikthe nga kopja (backup)» when the program opens.** A button with an icon in three places, all with the same window:
  - on the **first screen of a new installation** (above the USB import): choose the file, type its password if it has one — no account is needed, the installation is empty. Afterwards the accounts of the old PC sign in;
  - on the **login screen**, under «Hyr»: the same, and the owner's user name and password are asked once, because the data of this PC is replaced (a safety copy of it is made first, as before);
  - on the Backups page («Rikthe nga skedari», and «Rikthe» on every row of the list): with the signed-in user's own password.
  The window says "not a LIKApcs backup" for any other file before anything is sent, and shows the password field only for a file that has one.
- **A loading bar with a percentage** for making the file and for bringing it back, with the step in words under it («Po kopjohet baza e të dhënave», «Po paketohet në një skedar», «Po shpaketohet», «Po rikthehet baza e të dhënave», «Po kontrollohen lidhjet mes të dhënave» …). One bar covers the whole of it: sending the file and restoring it, or making the file, saving it and reading it back. The share of each step follows the sizes involved, so the bar moves evenly whether the shop has gigabytes of videos or years of sales. Measured in the test set-up with a 292 MB database (733,000 rows) and 297 MB of pictures and videos, on a 2-core machine — not on a real shop PC: the file (319 MB) is made, saved and read back in about 20 s; a new installation is restored from it in 18–21 s; the number never stood still for more than 1.6 s. After that restore 67 of the 72 tables had exactly the same rows as on the old PC and all 242 files the same bytes; the other five tables are the ones a restore and the sign-in after it write to themselves (the audit log, the login sessions, the time of the last login, the list of backups, the bookkeeping of the updates).
- **The new PC takes the old one's place.** A restore of a file from another installation takes over its identity, and the gaming PCs come back with their approval: PCs that find the main PC by themselves connect to the new one without being approved again. The program must be switched off on the old PC — two main PCs with the same identity on one network would both answer. A gaming PC whose server address was typed by hand needs the new address, unless the new main PC gets the old one's IP address. (The older «Eksporto në USB» transfer is unchanged: it still sends the gaming PCs to be approved again.)
- API: `POST /backups/file`, `GET /backups/jobs/:id` (no sign-in), `POST /backups/:id/download-ticket`, `GET /backups/:id/download?ticket=`, `POST /backups/:id/restore-job`, `POST /system/restore/upload` and `POST /system/restore` (only while no user exists); header `x-archive-password-utf8`. No migration. See `docs/backups.md` and `docs/network-protocol.md`.

### Changed

- **A backup is checked before it counts as made.** The list inside every archive now has the checksum of every table and of every uploaded file, and the finished archive is read back against it: an archive that misses anything is deleted and the backup fails, instead of the gap being found on the day of a restore. This holds for the daily backup, «Bëj kopje tani» and the safety copies too.
- **A restore checks everything before it changes anything.** Every table and every file of the archive is compared with that list first; a file that was cut short on a bad USB stick, or changed, is refused with nothing touched. While restoring, the number of rows of every table and the number of files must come out as listed. An archive from before this version has no such list: it restores as before, checked by sizes and counts, and the result says so.
- **A backup from an older version opens on a newer one.** Until now an archive could only be restored on exactly the version that made it ("install the matching version first"). It is now brought up to the running version the way an update would have done it, in a scratch database, and only then restored. An archive from a **newer** version is still refused: update the program on that PC first.
- Packing a large backup no longer holds the server. The archive was compressed on the server's main thread, so while a big backup was made (the daily one too) an answer to the till waited 0.3–0.4 s, again and again; it is now compressed beside it, and the longest wait measured is 0.06 s. The checks above cost time: the same backup takes about a fifth longer than in 0.37.0 (13 s instead of 11 s for the 319 MB archive of the test set-up).
- Uploading an archive: the limit is 64 GB instead of 4 GB; a name that is already taken gets `-2`, `-3` instead of an error; the file picker also shows archives with a password (`.enc`).
- The report inside every archive (`report.txt`) says how the file is brought back.
- The first screen of a new installation keeps its two cards together in the middle and scrolls on a small window.

## [0.37.0] - 2026-11-21

### Changed

- **Speed on a small main PC.** Nothing works differently; the screens that stay open all day (Stations, the till) cost far less. Measured in the test set-up with a database grown to about a year of use (29,000 sessions, 61,000 sales) — not on a real shop PC:
  - **Stations and the dashboard figures no longer read the whole history.** For every PC the Stations list asked "which ended sessions still wait for their money" by reading every session there ever was, twice; the figures above the board did the same. Both were asked on every switch to Stations (F9) and after every event from a PC. With new indexes the list answers in 7 ms instead of 430 ms and the figures in 23 ms instead of 436 ms; the list of bills waiting at the desk in 11 ms instead of 44 ms; the Sales list in 8 ms instead of 62 ms for one day, and in 80 ms instead of 1.3 s for all dates.
  - **The PCs' heartbeats no longer fill the database.** Every PC wrote a row every 10 seconds that nothing ever read. They were meant to be kept for 7 days, but the clean-up only ran after the server had been up for 24 hours without a restart — on a main PC that is switched off at night it never ran, so the table and every backup (which copies it) only grew: about 3 MB for every hour that 24 PCs are on. The update empties it once (in the test set-up the database went from 941 MB to 292 MB and a backup from 8.8 s to 4.8 s). From now on a connected PC is written when something about it changes and otherwise once a minute, one load sample is kept every five minutes, and the clean-up runs a minute after start-up and every 6 hours. A restore of an older backup does not bring the old heartbeats back. "Last seen" and the online state are unchanged.
  - **Product pictures have a small copy for the tiles.** The till shows a picture 48 px wide but had to decode the full one (800 px, or as large as a link gave) for every tile: with 120 products, opening the till for the first time cost about a second of processor time, most of it pictures. Each picture now gets a copy 160 px wide, and the till, the Products list, the PC-menu editor and the ads product browser show that one (the first opening of the till: 0.97 s → 0.31 s of processor time). The copies of the pictures that are already there are made by the Admin in the background, starting 15 seconds after it opens, one at a time while the PC is idle — an account that may manage products has to be signed in for that. A new picture gets its copy when the product is saved. Until a copy exists the full picture is shown, as before.
  - **The top bar asks only whether a shift is open.** It asked for the whole shift every half minute and after every sale or session event — with every movement of the shift in it, 600 kB once the shift has 2,000 movements. Idle on Stations, the Admin now takes 94 kB a minute from the server instead of 1.3 MB.
  - **A burst of events refreshes each list once.** One action at the desk arrives as several events, and ten PCs switched on together as ten; each event restarted the same requests, and the server answered all of them for nothing. The refreshes are now gathered for 0.2 s.
  - The till and the Stations page ask for the offers without the profit and the "sold so far" figures, which they never showed (the Products page still gets them).
  - The embedded PostgreSQL starts with `jit=off`.
- API: `GET /cash/status?brief=true`; `GET /offers?money=false`; `imageThumbUrl` on a product and on an offer's items; `PUT /products/:id/image/thumb?of=`; `GET /catalog/product-thumbs/missing`. See `docs/network-protocol.md`.
- Migration `0063_speed.sql`: indexes on `gaming_sessions`, `sales`, `sale_items` and `time_credits`; `products.image_thumb_path` / `image_thumb_of`; empties `station_heartbeats`.

## [0.36.1] - 2026-11-20

### Changed

- **Offers: "Shto ofertë" beside "Shto produkt", with the stock and the profit.** Admin › Products has the button "Shto ofertë" in the page header, next to "Shto produkt". The form opens with the list of products, each with what is in stock: one click chooses a product (typing narrows the list, and capitals or ë / ç do not matter — "cips" finds "Çips"), and the price is the next thing to type. It takes one product or several, the PC minutes and one price for all of it, and shows at once what one sale of the offer earns: the price without VAT, less what its products cost to buy (the average purchase cost, else the product's purchase cost) — with the VAT inside the price written beside it. A product with no purchase cost is named, because the profit counts it as free until the cost is set on the product; a price below the cost shows the loss in red. The "Ofertat" card lists for each offer how many the stock covers, the profit on one, how many times it was sold, the takings and the profit in all.
- **Offers at the till: one click, no PC asked.** A click on the offer's tile puts it in the sale at its price; another click makes it two (− / + and a typed number work as for a product). The tile shows how many the stock covers and the till does not sell past it — the stock is shared with the same product sold on its own. Nothing is asked about a PC or a name and no PIN is printed. The receipt has one row for the offer with its count ("2 × 3.00") and what it holds under it.
- **The paid minutes show where a PC is started.** After the sale the minutes wait at the desk as paid time for any PC. Stations › "Nis" shows them as the first tile, green, with the offer's name ("60 min · e paguar te arka", and how many wait): one click starts the PC with them and nothing is charged again. "Shto kohë" on a running paid or pay-at-the-end PC has them at the top: one click adds them. They carry the customer's name when the sale had one. A PC on open time cannot take them, and the phone app does not list them yet — they are given from the Admin.
- Stations › "Ofertë" on a selected PC still sells an offer for that PC and starts it, as in 0.36.0.
- API: `POST /offers/preview`; `stockUnits`, `profit` and `sold` on an offer, `stockMilli`, `stockLimited`, `taxRateBp` and `unitCostMills` on its items; an item `{ offerId }` alone on `POST /sales`; `offerName` on a time credit. No migration. See `docs/network-protocol.md`.

### Fixed

- **Product search: capitals and ç / ë no longer matter.** A product whose name has a capital Ç or Ë ("Çaj", "ÇOKOLLATË") was not found by typing its name — neither "çaj" nor "Çaj" — only by a part without that letter. The database folds the letters A–Z only, so the search now folds both sides itself: "caj", "çaj" and "ÇAJ" all find "Çaj", and "uje" finds "Ujë". This is the search of the POS, of the Products page and of the purchase form (`GET /products?q=`); the name, the SKU and the brand are searched this way, a barcode still has to match whole.

### Removed

- The POS window "Kush i merr minutat?" (which PC, or a name with a PIN): the till no longer asks. The "Ofertë e re" button inside the offers card became "Shto ofertë" in the page header, and the "Ofertat" card is not shown while there is no offer.

## [0.36.0] - 2026-11-20

### Added

- **Sessions: minutes on debt or "to pay at the end", for one PC or many.** "Shto kohë" now has three ways to pay, the same for one PC and for a selection of several: now (cash, card, split), "Pagesë në fund" — nothing is taken now, the minutes go on each PC's bill and come up at the desk when the session ends — and "Borxh" on a registered customer's name. Until now a batch of PCs took cash or card only, and for a single PC the customer picked in the window was never sent, so "pay later" was refused. Minutes added "to pay at the end" are owed in full once the time runs out; when the session is stopped earlier only the time used beyond the paid part is owed; taking minutes off removes the unpaid ones first. The PC's widget shows what is owed for them.
- **Sessions: the customer by name.** "Klienti" on a running session (and for several selected PCs at once) puts the registered customer — or a typed name — on the PC, and changes or clears it until the bill is paid. The tile and the selection bar show the name and what is unpaid right now. A click on the name opens the customer's bill: every PC they have open, what was bought on each, what is unpaid now, the debt from before, the total — and "Paguaj". Products put on the PC take the customer's name.
- **One receipt for several PCs, at any time.** "Paguaj" for one PC, for the selected ones or for all: one window, one total, one payment (cash, card, split, or debt on one name), one receipt with a line per PC and the products of each. The customer can pay before the session ends: a paid PC pays its added minutes and its products and runs on; a "pay at the end" PC pays its reserved amount and runs on as a paid session; open time is stopped and billed by default, and with the switch off it pays the time so far and runs on (the rest is owed at the end, and such a session can no longer be cancelled). "Paguaj të gjitha" of the waiting list makes one receipt too (it made one per bill) and includes paid PCs that ended with products.
- **Nothing ends unpaid without being seen.** The waiting list ("Për arkëtim") is also on the POS page. When a PC ends with something unpaid — time or products — the Admin beeps and says so on whatever page is open, with the amount. Closing the till names the PC bills that are still unpaid, with a button to them. A cancelled session keeps the products that were on its bill on the waiting list instead of dropping them, and a paid session that ends with unpaid added minutes waits like any other bill.
- **Prices: "Falas deri në (minuta)".** A price rule can give the first minutes free: a session no longer than that costs nothing; past it the whole time is charged from the first minute. 0 (the default) changes nothing. It applies to measured time — open time, or "pay at the end" stopped early — never to minutes that were bought.
- **Internet access on a quick bar.** A slim bar at the bottom of the POS and of the Stations page with up to four packages, name and price only. On the POS a click puts the package in the cart; on Stations it opens a small sale. The code is shown only after the payment, never before. Which packages are there is chosen with "Në shirit" in the package's codes window; with none chosen the first packages show by themselves.
- **Offers: products and PC minutes at one price.** Admin › Products has an "Ofertat" card. "Ofertë e re" takes the products, the minutes (none for a products-only offer) and the price; the name is made from them ("Coca-Cola + 60 min") until one is typed. "Bëje ofertë" on a product's row opens the same form with that product already in it, so only the price is left to type. Each offer has a switch that takes it off the till and puts it back. On the POS the offers are tiles marked "Ofertë" — first under "Të gjitha", alone under the "Ofertat" chip: a click asks which PC gets the minutes (or a name, when the customer has no PC yet) and puts one line at the offer's price in the cart, beside any other product. On Stations a selected PC has the action "Ofertë": pick the offer, take the money. When the sale is paid a free PC starts with the minutes and a running one gets them added (a paid or pay-at-the-end session; a PC on open time takes none); without a PC the minutes are sold to a name with a PIN, like PC time at the till. The receipt has one row for the offer, with what it holds under it. Each product leaves the stock, and the sale keeps one line per product and one for the time — together they cost the offer's price, shared by what each costs outside the offer — so stock, profit, tax and time reports count an offer as any other sale. An offer is paid at the till: it is not parked, not put on a PC's bill, not a staff purchase and not sold offline; a product that ran out stops the whole offer.
- API: `POST /sessions/pay/quote`, `POST /sessions/pay`, `PATCH /sessions/:id/customer`, `GET /sessions/open-bills`, `GET /sessions/by-sale/:saleId/receipt`, `PUT /internet-access/bar`, `GET/POST /offers`, `PUT/PATCH/DELETE /offers/:id`, an item `{ offerId, stationId?, holderName? }` and `offerStarts` on `POST /sales`; `later` and `customerId` on `POST /sessions/:id/extend` and `POST /sessions/bulk-minutes`; `dueCents`, `advanceCents`, `unpaidSeconds` on a session, `customerId` and `dueCents` on a station's session, `freeMinutes` on a price rule, `inBar` on a package; setting `pos.internet_bar`. See `docs/network-protocol.md`.
- Migrations `0060_session_open_amounts.sql` (`gaming_sessions.unpaid_cents`, `unpaid_seconds`, `paid_cents`; `pricing_rules.free_minutes`), `0061_bill_without_receipt.sql` and `0062_offers.sql` (`offers`, `offer_items`; `sale_items.offer_id`, `offer_name`, `offer_group`).

### Changed

- A bill that owes nothing — a session inside its free minutes, or one that was paid in full while it ran, with no product on it — is closed without a receipt of 0.00 and does not wait at the desk.
- Admin › Stations: six actions fit in the bar before "Më shumë", so "Shto kohë (n)" and "Paguaj (n)" for several selected PCs are in view.

## [0.35.4] - 2026-11-19

### Fixed

- **Client: the countdown stays on the screen during a game, at every resolution.** With "Fshih gjatë lojës" off, a game that sets a resolution of its own (CS2 or CS 1.6 at 1024×768, 800×600 or 640×480 on a full-HD or 4K desktop) left the widget where it stood on the desktop: outside the smaller screen, so the minutes were not seen for the whole game. Up to 0.34.0 the 15-second widget check moved it in; 0.35.3 stopped every window call during a game, and this move with them. The widget is now put in its corner of the game's screen once the same game has held the same screen for eight seconds: one move, and nothing is shown, raised, resized or focused. It is never moved sooner after the screen or the program in front changed — 0.35.0–0.35.2 moved it within a second of the game's change of resolution, and games minimized as they were entered. A game that keeps the desktop's resolution finds the widget in its corner already, and nothing is touched.
- Client: back on the desktop the widget returns to its corner after eight seconds on the same screen. A customer who leaves the game for a moment (Alt+Tab) and comes back finds the widget where it was in the game.
- Client: on a screen narrower than the widget (a wide card in a 640×480 game) the widget starts at the screen's own corner, so the beginning of the card is what is seen.

### Changed

- Admin › Stations: a PC whose widget is still outside the game's screen after those eight seconds says so — "Widget-i s'shfaqet në PC", with `off-screen:<game>` in the tooltip. On the PC, `crash.log` (`%LOCALAPPDATA%\LIKApcs-Client`) gets one line per game: the game, its screen, whether the widget was moved and from where to where, and what Windows says about the game (Direct3D fullscreen; the game's window above the widget).
- Admin › Settings › Client screen: the hint of "Fshih gjatë lojës" says what on and off do. 0.35.3 advised leaving it on because a widget left on the screen could minimize a game; on the owner's PCs a widget that is left alone did not — games ran with the switch off.
- Build: the Tauri, tao and wry versions of both desktop apps are fixed in `Cargo.toml` (`tauri` 2.12.5, `tauri-runtime` 2.12.2, `tauri-runtime-wry` 2.12.3, `tauri-utils` 2.10.2, `tauri-build` 2.7.4, `tao` 0.37.2, `wry` 0.57.2 — what 0.35.3 was built with). No `Cargo.lock` is committed, so every build took the newest versions of that day, and a new one could change how a window behaves next to a game without any change here. The CI run notes the versions it resolved.

## [0.35.3] - 2026-11-15

### Fixed

- **Client: games keep the screen — the countdown widget hides again while a game is in fullscreen, as it did up to 0.34.0.** Since 0.35.1 the widget stayed on the screen during a game ("Fshih gjatë lojës" had been turned off in every installation), and games in exclusive fullscreen — CS2 at a resolution of its own, 4:3 on a 16:9 screen — were reported to minimize as soon as they were entered, also after 0.35.2 had stopped raising the widget over the game. A game in exclusive fullscreen holds the screen only while nothing else is on it. Now "Fshih gjatë lojës" is on again (the default, and migration 0059 turns the stored value back on); the widget is hidden within a quarter of a second of a fullscreen program coming to the front, and while that program is in front the client does nothing else to its window: it is not moved, resized, shown or raised (0.35.0–0.35.2 moved it the moment the game changed the resolution), and the widget check that runs every 15 seconds no longer repairs it there. Two seconds after the game is left the widget is back, in its corner. During a game the voice says the time.
- Client: a program counts as fullscreen at any resolution — a window without a caption that covers the screen it is on (1024×768, 800×600, 640×480), not only from 1280×720 up. The Alt+Tab switcher of Windows is no longer taken for a game: the widget stays as it is until the switch is over.

### Changed

- Admin › Settings › Client screen: the hint of "Fshih gjatë lojës" says what turning it off costs — with the countdown left on the screen, a game in "Fullscreen" can minimize as soon as it opens; off is for games that run in "Fullscreen Windowed".

## [0.35.2] - 2026-11-14

### Fixed

- **Client: a game is no longer thrown out of fullscreen.** 0.35.1 put the countdown widget back above the game's window once a second. A game in exclusive fullscreen (CS2 in "Fullscreen") holds the screen only while its own window is the top one: with another window put above it, Windows takes the screen away and the game minimizes — again every time it is opened. The lifting is removed: the client no longer changes the order of the windows. The widget shows on the desktop and over games in "Fullscreen Windowed"; over a game in exclusive fullscreen no window of another program can be shown, and there the voice says the time. "Fshih gjatë lojës" (Settings › Client screen) stays as it is set.
- **Client: the lock screen always covers the whole screen.** The lock window took the size of the screen once, at the moment the PC locked. Locked while a game held the screen in a smaller resolution (CS in 4:3), it kept that size when Windows went back to its own resolution, and the desktop lay open beside it. Once a second while the PC is locked, a lock window that is not exactly over its screen is put over it again.
- Admin › Stations: the widget line reads "Widget-i mund të mos duket" also for a game whose window lies above the widget. Settings › Client screen: the hint of "Fshih gjatë lojës" no longer says that the widget is kept above the game.

## [0.35.1] - 2026-11-14

### Fixed

- **Client: the countdown widget stays on the screen during a game.** Two things took it away. First, "Fshih gjatë lojës" (Settings › Client screen) was on in every installation older than 0.35.0 and hid the widget on purpose in each fullscreen game; migration `0058_widget_stays_in_games.sql` turns the stored value off once — the switch is still there for whoever wants the widget hidden. Second, a game in fullscreen makes its own window "always on top" and, being opened after the widget, lands above it; the widget was made topmost only when the session started and then stayed behind the game. The PC now checks once a second whether the program in front lies above the widget and lifts the widget back to the top, without activating it, so the game keeps its focus and its cursor.
- What Windows does not allow: a game that takes the screen for itself alone (exclusive fullscreen with "fullscreen optimizations" switched off) shows no window of any other program. There the game's own display mode "Fullscreen Windowed" keeps the widget visible, and the spoken warnings of 0.35.0 reach the customer either way.
- Admin › Stations: the widget line of a PC says what is true. It read "Widget-i duket" while the setting had hidden the widget, and "Widget-i s'shfaqet në PC" on every borderless game although the widget was on it. Now: "Widget-i i fshehur gjatë lojës" (the setting), "Widget-i mund të mos duket" (Windows reports the game as Direct3D fullscreen; the tooltip names the game and the way out) or "Widget-i duket". The PC reports again when the cause changes, not only when visible turns to hidden.

## [0.35.0] - 2026-11-14

### Added

- **Voice on the PCs** — the customer PC now says the time warnings aloud: "Edhe pesë minuta", "Edhe një minutë" and, when the time runs out, "Koha juaj mbaroi". A game in exclusive fullscreen hides the countdown widget (Windows lets no other program draw over it); the voice is heard in every game and at every resolution. Settings › Client screen › "Zëri në PC": on or off, the language of the voice (Albanian or English), the volume, a short chime before the voice. Built-in voices exist for 15, 10, 5 and 1 minutes and for the end of the time; a warning at another minute plays the chime. The announcements follow the expiry warnings (Settings › Stations, default 5 and 1 minutes).
- Voice on the PCs: the owner's own recording for any announcement — "Ngarko audio" on its row (MP3, WAV, OGG or M4A, up to 2 MB and 20 seconds). It is stored on the server, reaches every PC at once and is played instead of the built-in voice; if it cannot be played, the built-in voice speaks. "Provo" plays an announcement on the Admin computer the way a PC plays it.
- API: `PUT /client/voice/:slot` (raw audio body, `?name=`), `DELETE /client/voice/:slot`, public `GET /files/voice/:name`; settings `client.voice_enabled`, `client.voice_language`, `client.voice_volume`, `client.voice_chime`, `client.voice_custom`; `voice` in the display configuration the PCs receive; `announce: {minutes}` on the `message.show` of a time warning and `reason: 'expired'` on the `session.end` of a session whose time ran out.

### Changed

- Client: on a new installation the countdown widget is shown during games — "Fshih gjatë lojës" (Settings › Client screen) is now off by default. An existing installation keeps the value it has stored (on, unless it was turned off): turn the switch off there to show the countdown during games.
- A time warning is sent only while its minutes are true. A mark that was passed more than half a minute ago — a session that began with less time, a resume or an extension near the end, a restart of the server — is skipped; before, "5 minutes" could be shown with 3 left.

### Fixed

- Admin (installed app): the app's content policy allowed pictures from the server but named no sound or video; media from the server is now allowed, which the preview of an own recording needs.
- The Admin in the browser (`/desktop`): sound files are served as audio.
- Client: the countdown widget keeps its corner when the screen changes under it. Its place was computed only when the session or the layout changed, so a game that switches the resolution could leave it away from its corner or outside the screen; it is now put back within a second, in the corner the owner chose.

## [0.34.0] - 2026-11-13

### Added

- **Internet access (Wi-Fi codes) sold as a product** — Products has a second button, "Shto internet access", next to "Shto produkt". A package ("Internet 1 orë", "Internet 1 ditë" …) has a name, a price and its codes, pasted in bulk: one per line, up to 5000 at a time (spaces, commas and semicolons also separate them; list numbers and quotes are dropped; a code repeated in the paste counts once). More codes can be added to a package at any time, and unused codes can be removed again. Each unit sold at the till gives the customer the oldest unused code: it shows large on the "sale completed" dialog (with a copy button), prints on the receipt and on a reprint, stays on the sale (Sales → the sale) and is never given out again. The stock of a package is the number of its unused codes ("N kode" on the product and on the till tile), so "running low" and "out of stock" work as for any product (warning at 10 codes unless changed). The phone and tablet till show the code after the sale as well.
- Internet access, the rules the server keeps: a code that already waits to be sold is never loaded twice (also not into another package); a code that was sold before is loaded again only when confirmed; a code is given at payment only — a parked sale takes none, and a package cannot go on a PC's bill, the PC menu or a staff purchase, cannot be bought in a purchase, cannot have its stock changed by hand and cannot be sold offline; a till that cannot show codes is refused (`409 ACCESS_CODES_NOT_SHOWN`), so an older phone app never sells a code nobody sees; a refund returns the money but the code stays sold; two tills selling at the same moment never get the same code. The codes are not written to the audit log (only how many were loaded, removed or sold).
- API: `GET /internet-access/packages`, `POST /internet-access/check`, `POST /internet-access/load`, `GET /internet-access/codes`, `POST /internet-access/remove`; `kind` on every product and `?kind=` on `GET /products`; `accessCodes: true` on `POST /sales` and `POST /sales/:id/complete`, and `accessCodes[]` on every sale line.
- Migration `0057_internet_access.sql`: `products.kind`, the table `internet_access_codes`, the movement types `codes_loaded` and `codes_removed`. The database itself refuses a package whose stock and unused codes differ, and any change to a sold code.
- **likalivepcs v1 (Android)** — a new app for the owner's phone (`apps/likapcs-live`, package `com.likapcs.live`): every sale as a notification the moment it happens (who sold, what, how much, the profit), who sold how much today, and every change the server records (refunds, cancelled sessions, free minutes, expenses, cash in and out, stock, prices, sign-ins) — also while the app is closed and the screen is off. It only reads, and the server is unchanged: it uses the admin WebSocket, `GET /live/snapshot` and the audit log, with an owner or administrator account. Its APK is built, checked on an emulator and published by its own workflow on a `likalivepcs-v*` tag, as a release that is not marked "Latest". See `apps/likapcs-live/README.md`.
- **likalivepcs 1.1.0 (Android)** — more to be told about, each with its own switch in the app's settings. The PCs: who woke which PC from the Admin ("Arta e ndezi PC 05", "… i ndezi të gjitha PC-të (12)"), a PC really coming on or going off (several in a row are one notification that grows: "U ndezën 12 PC"), shut-downs and restarts sent from the Admin, a PC that goes off during a session (an alert), a session's time running out ("PC 05: mbeten 5 min") and running out, and a reservation at its reminder time. Sessions are worded as what they are ("Arta nisi PC 05 · 60 min · 2.00 €", "… zgjati …", "… mbylli …"). Sales: a discount, a sale below cost, a sale above a set amount, no sale for a set time inside the working hours. The day: the turnover passing every set amount, a summary at a chosen hour, the debts due today. Quiet hours: notifications still arrive, without sound. The profit in a sale's message now has a discount on the whole sale taken off (the server's per-sale figure in `GET /live/snapshot` and `live.sale` adds up the lines, which do not carry that discount). The server is unchanged: PC power comes from `GET /stations` and `station.changed`, the rest from the audit log, `session.changed`, `GET /reservations`, `GET /debts` and `GET /settings/public` (the shop's time zone).

### Changed

- `POST /sales/:id/complete` sent again with the same `clientRequestId` answers with the sale it already completed (it used to answer `409`), so a till that lost the answer still gets the receipt and its codes.

### Fixed

- Backups: restoring a backup (also a transfer to another PC) failed with "Internal server error" whenever the database held a refund, a product on a PC's bill or a PC session started from PC time sold at the till — since 0.19.0. The tables reference each other in a circle and were loaded in an order that broke those references; nothing was changed by the failed restore. The references are now checked once, when every table is back; a backup with a broken reference is still refused. A backup is restored by the version with the same database schema, so take a new backup after this update.

## [0.33.4] - 2026-11-12

### Fixed

- POS: a product that is tracked and may not go below zero can no longer be put in the sale beyond its stock — by a click, a search, a barcode or a typed quantity. The till says what is left ("Vetëm 3 në stok: …") and adds nothing more. Products allowed below zero and products without stock tracking are not limited. Before, the cart took any quantity and the server refused only at payment, in English. Several clicks or scans in the same moment are counted one by one: none is lost and the limit holds.
- PC bill: products put on a PC's bill are checked against the stock when they are added (what already waits on other bills counts as taken), with `409 out_of_stock` and what is left. Before, any quantity was accepted and the bill then could not be closed (`INSUFFICIENT_STOCK` at the end of the session). The end of a session now always closes its bill: its order lines were handed over already.
- Stations: starting several PCs at once. The start dialog no longer shows a "PC time sold at the till" block with a disabled "Start 0 PCs…" button when no paid minutes exist. With paid minutes, one click starts every selected PC: the PCs with paid minutes use them, the others take the chosen time. One payment for a group can be shared equally over the selected PCs ("300 min" for five PCs → 60 min each).
- Stations: a failed bulk start names the reason per PC, not only the PC codes.
- Stations: a PC no longer keeps the customer's name or a "Debt" mark after the session ended and its bill went on the customer's tab. The debt stays with the customer (Debts); the name stays on a PC only while its bill still waits for the payment.
- Reservations: a session started on a booked PC long before the booked time no longer uses up the booking (the PC used to be marked "started" and the booking lost it).
- Reservations: the name of a booking no longer shows on a running session of someone else on that PC.

### Changed

- Reservations: a booking no longer marks its PCs. The PC cards show no "Reserved" state, pill, time, countdown or name; a booked PC is used freely until the booking's reminder time and nothing asks for a confirmation before it.
- Reservations: the reminder is a card that stays on the screen, on every page, until it is answered (it was a four-second toast). It appears at the reminder time (10 minutes before; the house default is changed in the reservations dialog, and the API takes it per booking) and again at the booked time, each with the chime. It shows who comes, the phone, the PCs and whether each is free or in use.
- Reservations: "Arrived — start the PCs" (on the reminder and in the reservations dialog) opens the start dialog for the booking's PCs with the name filled in; choosing the time starts them all. There is no confirmation dialog. A PC the customer already sits at is marked as arrived.
- Reservations: inside a booking's window the start dialog shows a ticked note "Reserved for … — the booked customer arrived"; unticked, someone else starts the PC and the booking keeps it (`ignoreReservation` used to use the booking up).
- Reservations: when a booking reaches its reminder time the server tells its PCs, so every desk knows about it without a reload.
- Stations: the "Debt" figure in the header counts the PCs in use by a customer who owes money.

### Added

- Reservations: a booking can be changed — time, PCs, name, phone, notes, tolerance (`PATCH /reservations/:id`). The dialog shows the day (today, tomorrow, date) and how far each booking is.
- `POST /reservations/:id/check-in`, `reservationId` on `POST /sessions`, `remindMinutes` / `remindAt` on a reservation, and the setting `reservations.reminder_minutes` (default 10).
- Migration `0056_reservation_reminders.sql`: `reservations.remind_minutes`.

## [0.33.2] - 2026-10-09

### Fixed

- Stations: a finished customer's name stays on the PC only while the bill is unpaid or the customer still owes. After the payment, with no debt left, the name is removed (it used to stay until another session started on that PC).
- Stations: "Debt" shows on a free PC only when the bill of its last session still has an open debt. It used to show the customer's total balance, so a PC showed debt even with no open bill. A PC with a real debt keeps the customer's name.

## [0.33.1] - 2026-10-09

### Added

- Gaming Stations: a PC can show a name for the running session only. It is taken from the customer's name when a session starts, or set by hand from the PC menu ("Emri në këtë PC"). When the session ends, the PC goes back to its own name (`stations.name`). Stored in `gaming_sessions.pc_label` (migration `0055`) and sent as `pcLabel`; changed with `PATCH /sessions/:id/pc-label`.
- Phone APK: server connection state in the header (online, offline, no internet).
- Phone APK: PIN lock. It locks after one minute in the background or five minutes without a touch. Five wrong PINs sign the account out. The PIN is stored on the phone only, as a salted hash.
- Phone APK: the cash count can be entered by note and coin; the total fills the counted amount.
- Phone: the stock screen shows every product with its stock, status and a bar against the minimum. Filters: all, out, low, plenty, OK, to order, with or without barcode, active or inactive, by category. Sort by name, stock, stock against minimum, value, category or last change. Cards or a compact list. Search with a barcode scanner or by voice where the phone supports them, and recent searches. Details sheet with the 30-day sales chart, days of stock left and recent movements. Add stock, count physically and record damage or expiry (with undo for one minute; large amounts need a second tap and the phone PIN if one is set). Copy the order list and export the list as CSV. Settings for what counts as plenty of stock and whether prices show.
- Phone: a stock change on the phone asks for `inventory.adjust`; the server still checks it.
- Phone APK: native system notifications for prepaid PC time (5 minutes left, time up) and for PCs that go offline, also while the app is in the background.
- Phone: the stock screen searches the whole list on the phone (accents and typos are ignored, barcodes too), filters by supplier, and sorts by best sellers and days left. The product sheet shows minimum, note, variants, supplier, 30-day sales chart and the last movements; "Shit tani" puts the product in the sale basket; the count sheet has "Tjetra" to go on to the next product; "Faturë hyrje" saves several products on one invoice. Stock alarms can be paused for 1 or 4 hours; a swipe left or a long press adds stock. The last list stays visible offline.
- Phone: the barcode scanner falls back to a built-in decoder where the browser has no barcode detector.
- Phone APK: a different sound for each kind of alert (sale, PC, call, reservation, staff login, debt, low stock, time, error), also for the system notifications.
- Phone: the barcode scanner beeps and vibrates when a code is read. The scan button is always shown. A typed or scanned barcode in the search box (Enter) opens the product with a beep.
- Phone: POS. Holding a product for half a second adds five pieces. "Most sold" sorts the products by use on this phone. A low stock note shows on the tile (5 or fewer). The basket is kept for 10 minutes after the last change (also after a reload). "Clear basket" asks for a second tap. The savings from promotions show in the total.
- Phone: Settings → Notifications: "Quiet for 1 hour" stops the in-app sounds and vibration on this phone. System notifications still appear.

## [0.33.0] - 2026-10-09

### Changed

- **Stations (admin)**: every view (Grid, List, Compact, Detailed) selects PCs the same way: click, Ctrl/Cmd+click, Shift+click, a checkbox per PC, Space on the focused PC, Ctrl+A, Esc, rubber-band drag over the map, a click on a zone title, and **Select all PCs** (visible PCs only).
- **Stations (admin)**: Grid cards are simpler: PC code, state tag, timer, bill line and badges. The timer and bill line appear only when they add information.
- **Stations (admin)**: the action bar is one row: the selection, the main actions and **More ▾** for the rest. Only the actions that apply to the current selection are shown.
- **Stations (admin)**: the reservations dialog works in three steps: **When** (quick hours or a date and time), **Which PCs** (PCs already booked for that hour are marked) and **Who** (customer and tolerance; phone and notes are optional). Coming reservations are grouped by hour, and cancelling asks for confirmation.
- **Admin**: in a phone-width window (760 px or narrower) the sidebar becomes an icon rail and the topbar hides its secondary items (shift and server status, update badge, Live badge, shortcut hints).

### Fixed

- **Stations (admin)**: in List, Compact and Detailed views a click on a PC no longer clears the selection. Before 0.33.0 those views could not select a PC.

## [0.32.0] - 2026-10-09

### Added

- **Stations (admin)**: redesigned Gaming Stations board for internet cafés. Four views from **View ▼** next to the icon-size slider: Grid, List, Compact and Detailed. Each PC card shows its state (Active, Awaiting payment, Debt, Offline, Reserved), session time, products and total. Header figures: active, free, awaiting payment, debt, revenue today and products sold. Hovering a PC shows the customer, time, products, total and start time. The view is saved to the account.
- **Stations (admin)**: PC reservations. Staff book one or more PCs for a time, with a tolerance (default 5 min, changeable per reservation). A reserved PC starts only after staff confirm. A reservation that is not checked in is released automatically after its tolerance. Warnings 10 min before and at the start (in-app toast and sound).
- **Stations (admin)**: manual badges per PC (V.I.P, Tournament, Premium, Birthday).
- **Server**: `GET/POST /reservations`, `POST /reservations/:id/cancel`, `PATCH /reservations/:id`; `409 reservation_conflict` when a start hits a held PC; `reservation.changed` push event.

## [0.31.0] - 2026-10-09

### Added

- **Live tracking** (admin, `/phone/`, `/tab/`, desktop): today's turnover (VAT included), gross and net profit,
  expenses, losses (refunds and stock loss), debt given and collected, drawer expected cash, staff on duty with hours
  and last sale, top products and a live sales feed (cashier, product, amount, profit).
- Permission `live.view`: owner and admin by default (migration 0053); the server filters the live sale event by it,
  so a cashier never receives it.
- Sale notification while the admin screen is open: grouped per cashier within 2 s (at most 5 s), a toast, a short chime
  and, on phones, a vibration. Closed apps get no notification (needs HTTPS or the native app).
- Profit per sale is net of VAT and minus the purchase cost (as in the profit report). A sale with a product that has no
  cost is marked "no cost" instead of showing a profit that is too high.

### Fixed

- Cash: the payment-method line of a shift (phone and admin «Arka») now takes the change off the cash, the same as the reports and the drawer. A cash sale with change showed the full amount handed over (e.g. 6.50 € for a 1.50 € sale with 5.00 € change); it now shows the cash kept (1.50 €).
- Phone: the close-shift sheet shows the amount expected in the drawer before you confirm, and the difference as you type. An exact count shows «Saktë» (Exact) with no sign; a difference shows its sign and the colour of the warning threshold.

### Changed

- Staff report: hours come from what each person did in a shift. A shift someone else opened gives the cashier their first-to-last sale or drawer movement there; the opener keeps the whole shift. Overlapping spans on two registers count once. Someone who acted in an open shift in the last 30 minutes is on duty now.
- The staff report counts shifts a person worked in (opened, or sold / moved cash in), not only the ones they opened.

### Tests

- `test/integration/staff-hours.test.ts` (new): two cashiers sell in a shift the owner opened; both get hours and are on duty; after the close nobody is on duty.
- `cash-reports.test.ts`: the cash line by method is 450 (net of change), not 650.

## [0.30.1] - 2026-10-09

### Added

- Reports in the admin and the desktop (`/desktop/`): the «Summary» and «Staff» tabs of 0.30.0, with the same figures and the same date range.
- Live reports: when a sale, cash movement, expense, debt, wallet, purchase, order, product, stock or session changes, the server pushes a `reports.changed` event to the admin and to the phone and tablet. The admin and the phone refresh their reports at once. The staff screen keeps a 15-second refresh as a fallback. The event carries no data: the screens fetch the figures again.
- Tests: `test/integration/reports-live.test.ts` (a sale sends `reports.changed` to the admin socket; a read does not).

### Known gaps (not in this release)

- The hours of a person count only from the cash shifts they opened. Staff who never open a shift have no hours.
- Profit is only as complete as the product costs: a product without a purchase cost makes the gross profit too high. The screens show a warning when this happens.
- The phone and tablet screens were tested in a simulated browser only; touch on a real device is not tested yet.

## [0.30.0] - 2026-10-09

### Added

- Reports (phone and tablet): a «Përmbledhja» (summary) tab for any date range. It shows turnover with VAT, net profit, expenses, the drawer (net and counted difference), the detail lines and a day-by-day list. New endpoint `GET /reports/summary`. Every figure comes from the report it is named after, and the integration test checks they agree.
- Reports (phone and tablet): a «Punonjësit» (staff) tab, shown to users with the users permission. It shows who is on duty now (live, refreshed every 15 seconds), and per person the hours from the cash shifts they opened, sales, refunds with sales, and the shortage or surplus of their closed shifts. New endpoint `GET /reports/staff`.
- Tests: `test/integration/report-summary.test.ts` (one real cash shift run through the API, reconciled against the sales, profit and cash-book reports).

### Known gaps (not in this release)

- Admin and desktop (`/desktop/`) do not have the summary or the staff report yet.
- The staff screen refreshes every 15 seconds. Live push from the server is not wired to these screens yet.
- The hours of a person count only from the cash shifts they opened. Staff who never open a shift have no hours.
- Profit is only as complete as the product costs: a product without a purchase cost makes the gross profit too high. The screen shows a warning when this happens.

## [0.29.8] - 2026-10-09

### Added

- Phone and tablet, sale: split payment. A sale can be paid in several lines (cash, card, bank transfer, debt). Quick cash amounts («Sakto», 5, 10, 20, 50 €) and «+» buttons for the other methods. The change is shown and the sale stays locked until the full amount is given.
- Phone and tablet, start page: today's sales (count, net, average), the cash drawer balance (for users who may see the cash drawer), and the five most overdue debts with a «Thirr» (call) button and a «Pagesë» button.
- Phone and tablet: swipe down on the grip or title bar to close a sheet. A short vibration on the main actions (Android).
- Tablet: below 700 px wide, the navigation moves to the bottom of the screen.
- Tests: `e2e/` with a seed script, a screen-size smoke test and a real-sales test (phone and tablet) for a server with PostgreSQL.

### Changed

- Phone: the favourite stars in POS are at least 44 px.

## [0.29.7] - 2026-10-09

### Added (tablet at /tab/)

- Touch-first tablet app at `/tab/` on the LIKApcs Server (same origin, like `/phone/` and `/desktop/`). Side navigation, large touch targets (52px+), and grids that use the width of the tablet. It reuses the phone's screens and logic, and screens load on demand so the first load stays small. Build with `pnpm run build` in `apps/likapcs-tablet`; the server reads it from `LIKAPCS_TAB_DIR`, or from a `tab/` folder next to the installed server. `stage-runtime.ps1` copies it there.
- Phone app: new labels in English for the tablet shell (Main, More, Connected, Offline).

### Added (desktop in the browser)

- Admin desktop UI as a browser app at `/desktop/` on the LIKApcs Server (same origin as the API, like `/phone/`). Build with `pnpm run build:web` in `apps/likapcs-admin` (folder `dist-web`). The server reads it from `LIKAPCS_DESKTOP_DIR`, or from a `desktop/` folder next to the installed server. `stage-runtime.ps1` copies it there.
- Desktop-only features (embedded server, LAN discovery, Windows firewall, start at login, native updater) are not available in the browser; they show as unavailable there. The customer display works in the browser as `/desktop/display.html` (same origin).

## [0.29.5] - 2026-10-09

### Added

- Phone app, PCs: lock and unlock a PC, send it a message (10 s, 20 s or 1 min), and restart or shut it down. Restart and shutdown need «Fuqia e PC-ve» and ask for confirmation twice.
- Phone app, PCs: in selection mode, remove minutes from several prepaid PCs at once, or end the running sessions of the selected PCs (asks twice).
- Phone app, PCs: a warning when a PC goes offline, and once per session when a prepaid session has 5 minutes left.
- Phone app: cash drawer page (open the shift, deposits and withdrawals, close the shift with a count and a confirmation).
- Phone app: expenses page (list by period, add, void with a reason). A cash expense is taken from the open drawer.
- Phone app: low-stock page and a barcode check. In POS, a barcode typed or scanned and confirmed with Enter adds the product to the cart.
- Phone app, POS: discount (for users with «pos.discount»), suspend a sale, open a suspended sale from the list and finish it, or cancel it. Favourite products (★) are kept on the phone.
- Phone app, reports: CSV downloads for sales, cash book and sold products, for the chosen period.
- Phone app: new customer from the customer picker (name and phone), for users with «customers.manage».
- Phone app, Settings: language (Shqip or English), saved on the account. New field `language` in the preferences (`GET`/`PUT /auth/preferences`), default `sq`.

### Changed

- Phone app: the shell, menu, Settings, login, home, customer picker, cash, expenses, stock, PC commands and warnings are translated to English. The PC, POS, debts and reports screens are not translated yet.

## [0.29.4] - 2026-11-07

### Added

- Phone app, PCs: add or remove time on a running prepaid PC from one button. Removing takes 5–60 minutes off the clock with no payment (removed minutes are not refunded); adding is paid now, as at the desk. Removing is limited to what is left on the clock.
- Phone app, PCs: the spent time and the remaining time show hours, minutes and seconds.
- Phone app, PCs: «Të gjitha» selects every PC in selection mode, and «Asnjë» clears it.
- Phone app: a Menu button with Reports (sales, cash book and, with permission, profit; read only), Settings and sign-out.
- Phone app, Settings: theme (dark, light or follow the phone) and text size (normal or large). The choice is saved on the account, so the same username has the same look on every phone. New endpoints: `GET /auth/preferences` and `PUT /auth/preferences` (migration 0052).
- Phone app, POS: products with extras can be sold. Extras are chosen per line, and the same product with different extras is a separate cart line.

### Changed

- Phone app: the header «Dil» button moved into the Menu.

## [0.29.3] - 2026-11-07

### Added

- Phone app, PCs: wake offline PCs from the phone (Wake-on-LAN), one at a time or several together. Wake needs a MAC address on record for the PC.
- Phone app, PCs: select several PCs and start them together with the same settings. PCs that fail to start stay in the list with the reason.
- Phone app, PCs: pay with credit (debt) when starting or stopping a PC. A customer must be chosen. Stopping a postpaid PC on credit re-reads the live price before sending.

### Changed

- Phone app, POS: products whose tracked stock is 0 (negative stock not allowed) are no longer shown.

## [0.29.2] - 2026-11-07

### Added

- Phone app (`/phone/`), now complete for daily work from a phone (iPhone 6s/SE 375 px up to Pro Max):
  - **Debts:** customers with open debts, oldest first, with overdue markers. Pay the full balance or part of it, by cash, card, bank transfer or other. For cash, the amount received gives the change. Payment is applied to the oldest invoices first.
  - **PCs:** running and paused PCs with live time and price. Pause/resume, add time with payment, stop and collect. Open-time sessions are billed by the server to the minute. Starting a PC is allowed only when the PC is online.
  - **POS:** product search and categories, cart with quantities, optional customer, payment by cash, card, bank transfer, other, or on credit (requires a customer).
  - Start page with PC and debt totals and quick shortcuts. Only the actions the signed-in user is allowed to perform are shown.

### Changed

- Phone app: bottom navigation with four tabs; money actions are blocked while the phone has no connection; every money request carries an idempotency key.

## [0.29.1] - 2026-11-07

### Added

- Backups › Server and network: lists every address and port the server answers on (local network addresses found automatically, plus addresses typed by hand such as Tailscale IPv4, IPv6 or MagicDNS names), with API and phone-app URLs and copy buttons. Typed addresses are validated and must be a plain IP or host name (no scheme, port or path).

## [0.29.0] - 2026-11-06

### Added

- Android phone app (debug APK, Capacitor): the phone app can be installed on Android. On first sign-in the server address is entered once (for example `http://100.x.y.z:4700` over Tailscale). The APK is a debug build, not signed for Play Store publishing. Not yet tested on a physical phone; iOS is not built.
- Server CORS default includes `https://localhost` so the Android app (which runs from that origin) can sign in.

### Changed

- Stations page (admin): the status counts are filters (click one to show only those PCs). Less-used actions (Connect a PC, Show archived) moved to a "More" menu. The selection bar is compact when nothing is selected. Empty filter results show a message.

## [0.28.0] - 2026-11-06

### Added

- Till (POS) works offline on a PC: when the server cannot be reached, a sale is kept in a local queue with a PC-numbered local number (e.g. `PC2-000001`; the PC number is set once per PC) and a provisional, non-fiscal 80 mm slip is printed at once. When the connection returns the queue is sent to the server, which gives each sale its official, gap-free `R-YYYY-NNNNNN` number. Scope of this release: POS sales only (no offline sessions, customers with debt, price or settings changes).
- Staff purchases: an admin can record items taken for personal use. They are not sales and do not touch the cash drawer: stock goes out and an expense `staff_purchase` (method `other`) is recorded. Permission `pos.staff_purchase` (owner and admin by default, assignable under Roles & permissions). Earlier staff sales were converted to staff purchases and expenses and voided as sales.
- PCs with prepaid time can take extra products that are paid later. The paid time is not changed; products left unpaid stay on the bill and the PC appears under "Awaiting payment", where the unpaid products are collected.
- USB transfer: export the whole system to a USB drive as one encrypted archive, protected by a 4-digit transfer code, and import it on a fresh installation. Game-PC device links are not transferred and must be approved again. An archive from a newer version is refused, and the free space on the drive is checked before export.
- Phone app (PWA), served by the server at `/phone/`: sign in with username, email and password; screens for the day's summary, debts and PCs. Phone login is restricted to the phone client and rate-limited. Not yet tested on a physical phone; remote access (Tailscale) is not set up by this release.
- Backups archive every table of the database and the uploaded files.
- Sales list: offline sales show their local number and an "Offline" tag; a sale whose price changed while offline shows a "Price changed" warning.

### Changed

- Staff purchases no longer appear in the sales list or in sales reports.

### Fixed

- Same-origin requests from the server's own address are no longer refused by CORS.

## [0.27.4] - 2026-11-04

### Added

- Till (POS): choose a PC for the current sale in a row above the cart. Products added to the sale then go to that PC's bill: "pay later" puts them on the PC's bill (paid when the session ends), "pay now" takes the payment at the till while the lines stay on the PC. Only product lines, whole units, no extras and no discounts can go to a PC; the cart says why when it cannot.
- Server: a payment given with an order on a running (unbilled) session sells the lines at once (`POST /sessions/:id/orders`).

### Changed

- Till: the cart's tool buttons (free item, PC time, staff purchase) are icons with a tooltip, in one row.
- Removed the separate "Add to PC" button added in 0.27.3, in favour of the PC row in the sale.

## [0.27.3] - 2026-11-04

### Added

- Till (POS): an "Add to PC" button next to PC time. The desk picks a PC from a list of the PCs with a running, paused or unpaid session, then adds products (the normal price). A PC with a pay-at-the-end session gets the products on its bill; a prepaid or already collected PC gets them paid at once at the till.

## [0.27.2] - 2026-11-01

### Changed

- Tests only, no change for users: a test that the PC lists a product the desk added to its session, and a test that the backup archive holds exactly the database tables.

## [0.27.1] - 2026-11-01

### Added

- The desk can add products to a PC's bill from the PC session panel and from the collect dialog (any active product, not only the PC menu). On a pay-later bill the products join the bill and are paid with the time; on a prepaid or already collected bill they are paid at once as a sale. `POST /sessions/:id/orders` (`pos.sell`), audited as `order.staff_add`.

## [0.27.0] - 2026-10-29

### Added

- Change the price of a PC bill that is already paid (prepaid time, or a bill that was collected). A lower price gives the difference back as a `price_adjustment` refund, from the open cash shift for cash. A higher price takes the difference in on the same sale. The fixed price stays as the user set it.
- New permission `pos.adjust_paid` ("Change the price of a bill that is already paid"). The owner and admin roles always have it; other roles can be given it in Roles & permissions.
- "Change price" button on the Sales page for a sale that has PC time.
- Several PCs: prepaid bills are now included when the user has `pos.adjust_paid`, and the payment method can be chosen.
- Database migration `0049_pos_adjust_paid.sql` (permission, and `refunds.kind`).

### Changed

- The administrator role always keeps `pos.adjust_paid`; the Roles page locks that box for the admin role.

## [0.26.0] - 2026-10-28

### Added

- Backups can be encrypted with a backup password (AES-256-GCM). The key is kept in a local file next to the data, never inside the database or in a backup. Set it on the Backups page (requires the account password).
- Every archive contains a `report.txt` in Albanian: date, business, program and database versions, rows per table, photo/video files, and what is not included.
- Optional copy outside the PC: set a folder on another disk (for example a USB drive). After each successful backup the file is copied there and checked by checksum. A failed copy does not fail the backup; the result is shown in the list and in the audit log.
- Restoring or uploading an encrypted archive on a PC that does not know its key asks for the backup password. Older archives still open as before.

## [0.25.0] - 2026-10-26

### Removed

- The CS2 match server (0.24.0) is removed completely: the Admin "CS2 match" page and its menu entry, the install/start/stop/connect commands on the PCs, the RCON match commands (freezetime, restart, warmup end), the server routes and the CS2 config.
- Migration `0048` drops the `cs2_config` table, so the stored server and RCON passwords are deleted. Migration `0047` stays in the history.

## [0.24.1] - 2026-10-26

### Fixed

- CS2 server on a PC with a Public network: the firewall rules now cover all network profiles (Private, Domain and Public) and both UDP and TCP on the game port. They are added when the server starts (one Windows admin prompt, then remembered), so clients no longer get "Unable to establish a connection with a gameserver" on Public networks.
- The start result says whether the server is listening on its port. The Admin CS2 page shows the server PC's last result (refreshed every 5 s) instead of only the first reply.

## [0.24.0] - 2026-10-26

### Added

- CS2 match server (Admin → CS2 match). One PC is chosen as the server: the Counter-Strike 2 dedicated server is installed there with one click (SteamCMD; the firewall rules need one Windows admin prompt), and it can be started and stopped from the panel.
- One-click join: the chosen PCs start CS2 and join the server through a `steam://` link built by LIKApcs.
- Match commands over RCON from the panel: freezetime 3 s, restart in 3 s, and end warmup (`mp_warmup_end`).
- Server and RCON passwords are generated by LIKApcs, are never shown in the panel, and can be regenerated.
- Migration `0047` adds the `cs2_config` table (one row).

### Security

- The CS2 commands are not accepted by the generic station command route. A PC runs only the launch arguments and connect links that LIKApcs builds, and refuses anything else.


## [0.23.0] - 2026-10-25

### Added

- Windows desktop wallpaper per PC (migration `0046` adds `stations.desktop_wallpaper_file`). Station › Look sets it for one PC; the desktop app downloads it as JPEG and sets it, and puts the previous wallpaper back when the Admin clears it. Windows takes JPEG or PNG only; other pictures are converted to JPEG in the Admin.
- Bulk wallpaper: from the station bar, one picture for the selected PCs or for all PCs (Ctrl+A), as the lock-screen wallpaper or as the Windows desktop background (`PUT /stations/wallpapers?kind=lock|desktop&stations=all|<ids>`).
- Fixed payment or discount for several PCs at once (station bar "Pay"; `POST /sessions/bulk-settle`). Pay-at-the-end bills are ended and collected with the discount that gives the wanted amount, or each becomes a fixed amount; prepaid time is skipped and already paid bills are refused. Needs `pos.discount`.
- Backups include the uploaded files (product pictures, wallpapers, ad videos), not only the database. The archive has an `uploads/` folder next to `tables/`, and its manifest counts the files. A restore brings the uploads back as they were at the backup; older archives without them restore as before.
- "Remove time" for several PCs at once: the same minutes come off every selected running session (`POST /sessions/bulk-remove-time`). Each session is checked on its own, and the result lists every PC that changed and every one that was left unchanged.
- Expenses page: a switch between "Expenses" and "Stock purchases". The stock view lists goods received into stock (supplier, product, quantity, unit cost to 3 decimals, amount, purchase link), with a count and value total, filters (dates, supplier, search) and a CSV export. These rows are information only and are not added to spending: their cost counts in profit when the goods are sold.
- Payment method label "Staff" / "Stafi" (it used to show the raw translation key).

### Fixed

- The spending report showed stock-less purchase lines twice (as a stock row and as an expense). They are now listed once, as an expense.

## [0.22.0] - 2026-10-21

### Added

- Unit prices and costs with three decimals: a product's selling price and cost, and the unit cost of a purchase line or stock adjustment, accept up to 3 decimals (e.g. 0.125 €). They are stored exactly in mills (thousandths of €); the cent columns are the same value rounded.
- Migration `0045` adds the mills columns (`products.selling_price_mills`, `purchase_cost_mills`, `average_cost_mills`; `purchase_items`, `purchase_receipt_items` and `inventory_movements` get `unit_cost_mills`). Existing values are backfilled as cents × 10.

### Changed

- Sales still charge whole cents: a 0.125 € price is charged as 0.13 €, and the cost of a sold piece is booked as 13 cents. The sale line cost is `average cost (mills) × quantity`, rounded to the cent.
- Weighted average cost is computed in mills, so it no longer rounds to the cent at every purchase.
- Purchase lines are priced in mills; a purchase of 10 pcs at 0.125 € totals 1.25 €.

## [0.21.0] - 2026-10-21

### Added

- Reports → "Profit & spending" (next to "Sales"): the profit and loss for any period, on the accrual basis. Revenue without VAT, the cost of the goods sold, operating expenses and stock losses (damaged, expired, missing, counted short, adjusted down), with the net profit and margins. Refunded goods that were not put back on the shelf count as a loss. Beside it: the money that actually moved (cash sales and drawer expenses, supplier payments, what is still owed to suppliers), the stock brought in (received from suppliers, opening stock, stock gains) and data checks for products or movements without a cost.
- Reports → "Profit & spending" → spending register: every money-out and stock movement in the period, each tagged as profit (operating cost or stock loss), stock (held in inventory) or cash (paid to a supplier). Filter by type and effect. The CSV export "Spending register" has every row.
- Products → Add/Edit product: the profit per piece is shown live under the price fields. It is the price without VAT minus the purchase cost, using the chosen VAT category (or the default one). The line says how much VAT is inside the price, or added at the till, and the margin. A cost of 0 shows a hint to enter the cost.

### Changed

- Purchases: products added to a purchase start at 0% VAT, so no VAT is added unless you choose it. Each line that has a product VAT rate shows an "Add VAT %" button that applies that rate to the line.

### Fixed

- Stock adjustments without a cost (for example a damaged bottle) are now valued at the product's average cost, not at zero, so losses and gains show their real value in the reports.

## [0.20.12] - 2026-10-21

### Added

- Settings → Security: "Factory reset" for the owner account only. It asks for the signed-in username, the password and a tick box. Before anything is erased, the server saves a safety backup (type "Before factory reset", kept in the backup list and restorable there). Then it erases all records, accounts, settings, the audit log, sessions and uploaded pictures and videos, and the system asks for first-run setup again. The access roles, permissions and built-in units stay, so setup works straight away. The signed-in session ends.

## [0.20.11] - 2026-10-21

### Added

- Stations: "Remove time" (−) next to "Add time" (+) for one PC with a running prepaid or pay-at-the-end session. Steps of 5 minutes or quick picks; the session always keeps at least one minute. No money moves: a prepaid session keeps what was paid, a pay-at-the-end session gets a smaller reservation. Recorded as a correction and in the audit log (`session.remove_time`).

### Changed

- Pricing: the page now leads with fixed-price packages (the simple way to sell time) and calls the rules "Hourly rates". Rounding, minimums, validity, time windows, priority and happy hour move under a collapsible "Advanced" section in the rule and package dialogs; it opens by itself when a value there is non-default or invalid. No data or price changes.

## [0.20.10] - 2026-10-20

### Added

- Stations: when several PCs are selected, the PC time sold at the till is shown for each PC, and each PC starts with its own credit ("Start N PC(s) with their PC time"). A credit sold for a PC goes to that PC; a credit sold without a PC goes to the first free PC. No payment is taken again: the minutes were paid at the till. PCs without a credit keep the usual start options.

## [0.20.9] - 2026-10-19

### Added

- POS: "Add to debt" (F7, or the button next to Payment) puts the whole current sale on the customer's tab. The payment dialog opens on "Pay later", so instalments and a cash part can be set from the keyboard. Needs a customer and the "give debts" permission.
- POS: with a customer attached, the current sale shows his debt and balance right after his name. Both are read live from the server, so they update after every sale.

### Fixed

- POS: the payment dialog no longer loops ("Maximum update depth exceeded") when the customer display is connected.

## [0.20.8] - 2026-10-19

### Added

- PC time can be sold at the till without choosing a PC. The sale is for a name: the customer's name, a typed name, or "Klient". The price is the pricing rule for all PCs (no PC selected) at that hour; if there is none, the till says so and asks for one under Pricing.
- A 4-digit PIN is printed once with that sale (on the done dialog and the receipt). At any PC the customer chooses "Use prepaid PC time (no PC chosen)" on the lock screen, types the name and the PIN, and the PC starts with the minutes left. Wrong names and PINs get the same answer; five wrong tries lock the credit for 10 minutes.
- Sales list: "PC time" and "Refunds" filters. The totals show the PC minutes sold and used.

### Changed

- A PC-time credit made at a PC still works as before; desk staff can start a credit that belongs to no PC on any PC.



### Added

- Staff purchase ("Blerje e stafit") in the POS current sale: items are charged at their purchase cost, PC time is free, no discount and no customer. No money is taken; the stock goes out and the sale is recorded as a staff outflow with the user, date and time.
- Sales list: a "Staff purchases" filter.
- Payment without the mouse: ↑/↓ or 1–9 choose the method, Enter confirms, Esc closes. F2 moves to the customer field.

### Changed

- The POS current sale has a calmer header, a clear totals block and a larger pay button.

## [0.20.6] - 2026-10-17

### Fixed

- PC shutdown no longer shows a "reg.exe - Application Error (0xc0000142)" box. The client removes its Task Manager policy through the registry API instead of starting reg.exe while Windows is shutting down.

## [0.20.5] - 2026-10-17

### Fixed

- Station dialog, standard view: the PC row and its command buttons no longer touch the edge of the card.
- Station dialog: the footer buttons wrap onto a second line when there is no room, instead of running out of the dialog.

## [0.20.4] - 2026-10-17

### Fixed

- Live picture froze when a new size or rate arrived while a frame was being captured on the PC. The PC now follows the newest order.
- A focus view started from a grid thumbnail waited up to 2.5 s for its first frame. The new rate now starts at once.

## [0.20.3] - 2026-10-17

### Added

- Station right-click menu: "View screen" opens Live screens focused on that PC. It needs remote.view and is disabled while the PC is offline.
- Hover preview: resting the mouse on a station tile for a moment shows a small live picture at 480p. It stops when the mouse moves on, the page scrolls, or the page closes.

### Changed

- Live screens is no longer in the side menu. Open it from the station right-click menu.

## [0.20.2] - 2026-10-17

### Added

- Live control and view: the focus view has a Picture size choice (480p, 520p, 720p, 1080p). The default is 720p. The PC sends only the size asked for, shrunk by Windows itself, at 3 frames per second. Higher sizes use more CPU on the PC being watched, and the view says so for 1080p.

## [0.20.1] - 2026-10-17

### Added

- Live control (remote control, phase 2): in the focus view of a PC, "Control PC" sends the mouse and the keyboard to that PC. Owner and admin only (permission remote.control). Control stops when you leave the focus view, when the page closes, or when the session on the PC ends, and any key or button still held down is released. Each control on and off is written to the audit log.
- Live screens stop when the session on that PC ends: the view shows "Session ended".

### Added

- Settings → Client screen: "Block the Windows key in Steam games" (on by default). While a game installed by Steam is in front, the Windows keys do nothing, so a press cannot close the game by accident. Turn it off to allow the Start menu during games.
- Live screens (first step, read-only, LAN): Admin → Live screens shows a thumbnail of every station PC, refreshed every 2–3 seconds, and a focus view of one PC at up to 3 frames per second. Frames are shown only while the page is open and are never stored. A new permission, remote.view, controls it (owner, admin and manager by default). Each viewing session is written to the audit log.

## [0.19.9] - 2026-10-17

### Added

- Debts: an installment plan has its own parts. Each part shows its amount, its due date (monthly, same day, last day of short months), what was paid and whether it is overdue. The amount is split in cents: 10.00 in 3 parts is 3.34 + 3.33 + 3.33.
- Debts: a payment can be booked to one part ("Part to pay" in the payment dialog). Without a choice, the oldest unpaid part is paid first.
- Debts: the list shows the items of the sale, so each debt can be told apart.
- Debts: rescheduling a plan dates its unpaid parts again from the new date, monthly.
- Debts with installments that had no repayment yet get the schedule when the server is updated. Debts that already had repayments keep their old display.

### Changed

- Installments count the parts that are fully paid. A part that is partly paid is shown as the next part, with what it still owes.

## [0.19.8] - 2026-10-17

### Changed

- Till: "Sell off-inventory items" and "Installments on pay-later sales" are now on by default for new installations. Existing installations keep their current value: turn them on in Settings → Printing & POS.

## [0.19.7] - 2026-10-16

### Added

- Countdown widget: a new, plainest look "Only the time" (only the minutes left, no bar, no amount, no PC code).
- Countdown widget: two new corners, "Middle left" and "Middle right" (vertically centred on the edge of the screen).
- Settings → Client screen: "Hide in games" (on by default). While a fullscreen game (for example CS2) runs on the PC, the countdown is hidden and it comes back when the game closes. Switch it off to keep the countdown visible over games.

### Fixed

- The countdown widget no longer counts a desktop or taskbar as a game when deciding to hide.
- PC client (Windows): a staff notice, the "5 min / 1 min left" warning, a time extension, a gift or an order flash no longer makes a running game (e.g. CS2) glitch, and the mouse cursor no longer comes back on the screen. The countdown widget only moves or resizes when one of these arrives; it no longer leaves fullscreen or takes focus from the game. (This was meant for 0.19.6, which did not publish.)

## [0.19.6] - 2026-10-16

### Fixed

- PC client (Windows): a staff notice, the "5 min / 1 min left" warning, a time extension, a gift or an order flash no longer makes a running game (e.g. CS2) glitch, and the mouse cursor no longer comes back on the screen. The countdown widget only moves or resizes when one of these arrives; it no longer leaves fullscreen or takes focus from the game. Not yet tested on a Windows PC running a game: test before rolling out widely.

## [0.19.5] - 2026-10-16

### Added

- Admin, "To collect" strip: a single "Collect all (n)" button collects every waiting bill at every PC in one step, when bills wait at two or more PCs. One tender covers them all (cash, card or split); each bill keeps its own receipt. If the tender does not cover every bill, nothing is taken. Endpoint: `POST /sessions/collect-all`. The per-PC "Collect all at PC (n)" button stays as it was.

## [0.19.4] - 2026-10-16

### Added

- Stations map: a visible "Select all PCs" button on the toolbar (Ctrl+A already did this).
- Stations: "Stop" works for a selection of PCs. One confirmation stops every running session at once and reports each PC. Nothing is charged at that moment: postpaid and pay-at-the-end bills wait at the desk ("Pay all" on the PC), prepaid time was already paid, and open orders stay open. Endpoint: `POST /sessions/bulk-end`.

## [0.19.3] - 2026-10-15

### Changed

- Ads (customer screens, PCs and the counter's customer display): only slides inside an enabled album are shown. A slide with no album never shows, and neither does a slide in a switched-off album. Slides with no album stay in Admin › Ads, marked "No album", until they are moved into an album.
- Ads: a product with stock tracked at zero (or less) leaves every screen by itself and comes back when it is restocked. Admin › Ads shows it as "Out of stock". Products that do not track stock are unaffected.
- Ads on the PCs refresh at least every 60 seconds (was 10 minutes), and the counter's customer display every 60 seconds (was 5 minutes), so a sold-out product leaves the screens within about a minute.

## [0.19.2] - 2026-10-15

### Added

- Settings → Ads: the six main options (on/off, layout, transition, interval, shuffle, background) are at the top. Everything else is under "More options".
- Settings → Client screen: ten ready-made views from 800×600 to 3840×2160, each with a preview and an Apply button. Apply only fills the draft; press Save to send it.
- Ads grid 5×5 (up to 25 products per screen).
- Stations: a "Gift minutes" button on the PC (only for users with the gift permission). It opens the add-time dialog in gift mode.
- Stations map: at small icon sizes each PC is one line (status dot, code, timer or state).

### Changed

- Settings → POS & Printing: the sales switches (hide out-of-stock, off-inventory items, PC time, installments, card payments, credit days, wallet) are in their own "Sales (POS)" card. Receipt options stay under Receipts.

### Security

- Build tool: `esbuild` used by the server build bumped from 0.27.7 to 0.28.2 (fixes GHSA-g7r4-m6w7-qqqr, a low-severity dev-server file read on Windows). Build-time only; the shipped app does not run esbuild.

## [0.19.1] - 2026-10-15

### Added

- **Product extras with their own price (0.19.1).** A product can have extras (e.g. *Tost* with
  *Kackavall* +0.50), set in Admin › Products under *Extras* (its own Save). At the till, a product
  with extras opens a dialog to tick them; each combination is its own sale line, named
  `Tost + Kackavall`. An extra adds its price and never moves stock. The chosen extras are kept on
  the sale line (`sale_items.addons`, migration `0037_product_addons.sql`), so past receipts do not
  change when an extra is edited, and a parked sale resumes with its extras.

### Fixed

- **\"+ minutes\" on several PCs says what happened (0.19.1).** The dialog lists the PCs that will
  get the minutes and those that will be skipped, with the reason (no running session, or postpaid).
  After the step, a toast names each PC that was not changed. Before, only a count was shown.

### Changed

- **Ads have their own settings tab (0.19.1).** Settings › Ads holds the ad settings and the
  screen options that go with them (with a preview). Settings › Client screen keeps the customer
  display options only. The settings are the same; only where they are edited changed.
- **Widget colours: six more (0.19.1).** Teal, orange, fuchsia, lime, red and blue, next to the
  six existing ones.
- **Widget centre positions (0.19.1).** The countdown widget can sit at the top centre or the
  bottom centre of the screen, in addition to the four corners.
- **Stock-less purchase lines are expenses (0.19.1).** A purchase line for a product that does not
  track stock (a service, a consumable not kept in stock) is booked automatically as an expense
  (category *Other*, payment *Other*, the supplier linked) when it is received; a partial receipt
  books the received part. A stock product still goes into inventory as before. Migration
  `0038_stockless_purchase_expenses.sql`. Purchases received before this change are not
  converted; they stay as they were.
- **Managers can give free minutes (0.19.1).** `stations.gift` is granted to the manager role too
  (migration `0036_stations_gift_manager.sql`). Owner and admin keep it; every gift is audited.

## [0.19.0] - 2026-10-14

### Added

- **Optional till features, all off by default (0.19).** Settings › Printing & POS now has three
  switches: *Sell off-inventory items at the till* (the "Free item" button), *Sell PC time at the
  till* (the "PC time" button) and *Installments on pay-later sales* (the installments field).
  While a switch is off, its button or field is hidden in the POS and the payment panel.
  Existing data is not changed.
- **Off-inventory "free item" lines at the till (0.19).** The POS cart has a
  "Free item" button: a name and a price typed in (a service, a repair, a one-off), quantity 1–999.
  It takes the default tax rate and its price includes tax, like a catalogue product. No stock
  moves and no cost is booked, so the margin is the whole price. The line survives suspend/resume,
  appears on the receipt and can be refunded (restocking is a no-op for it). Each completed sale
  with free lines is audited with the typed names and prices (`sale.completed` → `freeItems`).
- **Cart stations: sell PC time now, the PC starts later (0.19).** The POS has a
  "PC time" button: pick a PC and minutes; the price is that PC's own quote, and the server
  quotes it again when the sale is made. Completing the sale creates a *time credit* for that PC
  (migration `0031_time_credits.sql`). Starting the PC from its station screen then uses it
  ("Use PC time (paid at the till)", all remaining minutes): no new sale and no second payment.
  Extending a session can also redeem a credit (`creditId`, minutes only). A credit is bound to
  its PC and used whole-request only: asking for more minutes than remain is refused.
  Refunding a PC-time line cancels its credit, but only while none of its minutes were used.
  Parking a sale that holds PC time is refused — it is completed or removed.
  Migration `0032_time_credit_sessions.sql` lets a credit-started session be billed without a
  sale of its own, with `time_credit_id` recording which credit paid for it.
- **Simple installments on a pay-later sale (0.19).** The "Pay later" tender has an
  optional *Installments* count (2–24). The debt records it (migration `0033_debt_installments.sql`),
  each repayment counts as one part, and the debt shows "N of M paid · next part X". No dates are
  scheduled — the due date still applies. Installments are refused on any tender but pay-later.
  Combined with the off-inventory item, this sells a PC build or service paid in parts.
- **Product variants — size, colour… (0.19).** A variant is a product of its own: its
  own barcode, selling price and stock. In Products, a product can be a *variant of* a main product
  and carries a label ("M", "42", "Red"); the main product lists its variant count. One level only:
  a variant cannot have variants, and a main product with variants cannot become one. Selling a
  variant moves only its stock. A main product with variants cannot be deleted (archive it instead).
  Migration `0034_product_variants.sql`.
- **Per-PC look and wallpaper (0.20).** Stations › *Look & wallpaper* sets one PC's
  own widget size, position, design, colour and ads on/off; *House setting* leaves a value to
  Settings › Client screen. Each PC can also have its own lock-screen wallpaper (JPEG, PNG, WebP or
  GIF, scaled down before upload). A change reaches only the PCs it touches, live. Migration
  `0035_station_looks.sql`.
- **Widget colour (0.20).** Settings › Client screen has a *Widget colour* for the
  countdown widget's accent (Indigo, Emerald, Sky, Amber, Rose, Violet, Mono). A PC can override it.
- **Layout presets (0.20).** Settings › Client screen › *Layout presets* saves the
  current widget, ads and lock-screen layout under a name. *Apply* loads it into the form and
  *Save* sends it to every PC in one step. Only customer-screen layout keys are stored.
- **Pay all: every bill waiting at one PC in one step (0.21).** When a PC has two or
  more bills waiting (pay-at-the-end sessions that ran out or ended), the *To collect* strip shows
  *Collect all at PC n (count)*. One tender step (cash, card or split; no pay-later) covers them
  all, in one transaction: each bill gets its own sale and receipt, open order lines included. A
  tender that does not cover every bill is refused and nothing is written; other PCs are not
  touched. Endpoint `POST /stations/:id/collect-all`, audited as `session.collect_all`. A PC with
  nothing waiting gets 409.
- **Cash book per shift (0.21).** Reports has a *Cash book*: one row per cash shift in
  the range (opening, cash in, cash out, expected, counted, difference). Open a row to see its drawer
  movements. Totals cover all shifts; counted and difference only the closed ones. The export
  kind *Cash book (one row per shift)* writes the same rows as CSV, with local times. Endpoint
  `GET /reports/cash-book`. The older *Cash shifts* table is replaced by this card.
- **Reports redesign (0.21).** Same numbers, new layout. A result card at the top
  (net sales minus expenses, with sales split by source). Titled sections: Sales (columns per day and
  per hour), Payments and sources (share bars with a legend, and the tables), Products, staff and
  gaming, Money out and cash. The charts are plain CSS, so they need no library and work offline.
- **Pay all shows every receipt (0.21).** After a pay-all step, the same *Payment recorded* dialog
  opens for each bill in turn, with its receipt number, change and Print. The collect response
  carries each bill's receipt payment (`collected[].payment`).

## [0.18.1] - 2026-10-14

### Changed

- **Gift minutes also for pay-at-the-end sessions.** A gift adds the time and nothing else: the
  reserved amount does not move, and an end-pay bill is capped at that reserved amount, so the
  gifted minutes can only be used inside the cap and never turn into money. Covered by an
  integration test (the bill of an overrun session stays at the reservation). Postpaid sessions
  still cannot be gifted — they run until stopped.
- **The gift permission is `stations.gift`, owner and admin only.** It replaces `sessions.gift`,
  which managers also had. Migration `0030_stations_gift.sql` moves the grants: owner and admin
  keep the ability, managers lose it until the owner grants `stations.gift` to a role again.
- **One payment step for "+ minutes" on many PCs.** Paid mode now opens a single tender panel
  (cash, card or split) for the whole selection, with the bill of each prepaid PC listed. The
  server splits that one payment across the bills (`allocatePayments`, shared package) and
  refuses the whole batch, before any time moves, when the tender does not cover the bills.
  Pay-later and balance are not offered here — a batch of PCs has no single customer. Change is
  the cashier's, never a per-session payment.

### Fixed

- **Bulk "+ minutes" on a pay-at-the-end PC** no longer treats its price as cash taken now. End-pay
  time joins the bill collected at the end, as it does for a single extension.

## [0.18.0] - 2026-10-14

### Added

- **"+ minutes" for a whole selection of PCs.** With several stations selected on the map, the
  Add-time action now opens one bulk dialog: presets (5/15/30/60), any custom amount up to 24 h,
  or a pricing package. Paid mode charges each running session its own quoted price as a normal
  cash sale (the dialog shows the live total before you confirm); PCs without a running session
  are skipped and reported. One toast summarises the outcome ("added on 6 · skipped 2 · total
  €4.50") and the whole operation is written to the audit log (`station.bulk_minutes`).
- **Gift minutes — free time, with a celebration.** A new permission `sessions.gift` (granted to
  owner/admin/manager by default; the owner decides who else gets it) unlocks a "Gift these
  minutes" toggle in the extend dialog and in the bulk dialog: no sale is recorded, the reason is
  optional and audited (`session.gift`), and the customer's PC answers with a ~4-second confetti
  BOOM over the widget and "+15 min — it's a gift!". Gifts only apply to prepaid sessions —
  end-pay/postpaid bill by elapsed time, so "free" minutes there would quietly turn into money;
  the server refuses them with a clear message.
- **Debts grouped by customer.** The Debts page now opens on one row per customer — open total,
  number of open invoices and the oldest due date, biggest debtor first, with search. Clicking a
  name drills into that customer's invoices with the existing per-invoice Pay and pay-all-debt
  buttons.
- **POS can hide sold-out products.** New setting "Hide out-of-stock products" (POS → Printing &
  display section, default ON): the POS grid shows only what can actually be sold. A barcode scan
  still adds a hidden/sold-out product — with a warning — so the cashier is never blocked.

### Changed

- **The station Details dialog is small again.** The standard view is a compact card: status,
  session controls and one slim device line. Device facts, connection logs and management
  (delete/archive/edit) wait behind the existing "Advanced" toggle.
- **The cash book shows the last 20 movements** by default with a "Show all" button, instead of
  rendering every movement of the shift at once.

## [0.17.1] - 2026-10-13

### Fixed

- **The timer widget no longer disappears on Windows PCs.** Some Windows 10/11 machines ran a
  session with games and an unlocked screen but showed no widget at all: the overlay window was
  alive yet invisible — hidden or parked off-screen by the shell, a display that was unplugged,
  or another program in exclusive fullscreen. The client now checks its own widget window every
  15 seconds while a session runs: off-screen or hidden windows are moved back and shown again
  automatically, and every check reports the truth to the server — `visible`,
  `healed-offscreen-or-hidden`, `hidden-after-heal`, or `fullscreen-app:<game>` when a game in
  exclusive fullscreen mode is covering everything (no window can draw above that; the report
  says so instead of silently failing).
- **The desk can see the widget state of every PC.** The station card shows a small widget badge
  next to the tasks badge: green "Widget OK" or red "Widget hidden" with the PC's own detail, so
  a café can tell instantly which PC needs attention. A hidden widget is also written to the
  audit log (`station.widget_hidden`) for later review.
- **A blank client window can no longer sit there silently.** If the interface does not report
  itself mounted within 10 seconds (broken/ancient WebView2, GPU driver issues), the PC now shows
  a native Windows message naming the cause and writes it to
  `%LOCALAPPDATA%\LIKApcs-Client\crash.log` instead of leaving a black rectangle nobody can
  explain.
- **Ancient WebView2 runtimes are rejected with instructions.** Windows 10 PCs that were never
  updated can carry WebView2 major versions below 90, which cannot render the app. The client now
  checks the runtime version at startup and shows "update WebView2 / rerun the installer" rather
  than failing invisibly.

### Added

- **LAN updates — client PCs update without internet.** Gaming PCs usually never see the
  internet, so the GitHub update feed never reached them. Admin › Updates now has **"Publish
  latest release to LAN"**: the server downloads the newest signed client installer once and
  serves it at `/api/v1/updates/client-manifest` in the standard Tauri updater format. Every
  client checks the LAN feed first (same minisign signature verification as GitHub — nothing
  unsigned can ever install) and falls back to GitHub only when the server has nothing newer.
  Publishing/removing is audited (`updates.lan_publish`, `updates.lan_unpublish`) and restricted
  to update/device permissions.

## [0.17.0] - 2026-10-13

### Added

- **End Task — close the games on a PC from the desk.** A new **End Task** button sits in the
  station action bar (one PC or every selected PC at once). It closes **only** the programs the
  owner lists in Settings › Stations › _End Task — the programs a PC closes_: bare `name.exe`
  entries, with one-click suggestions for the common games and launchers. LIKApcs-Client, its
  WebView2 and the Windows shell are refused by the Admin, by the server **and** by the PC's own
  Rust layer, so the list can never take a PC down or close the client itself; a protected name
  typed in the box is refused inline before it is even saved. The client runs
  `taskkill /IM <name> /F /T` per program and reports what it closed, what was not running and
  what it could not close — the station dialog shows that outcome as a small badge, and every run
  is audited (`station.command.tasks.end`, `station.tasks_ended`).
  The button **never disappears**: it is simply not pressed, or pressed (green, sunken) once the
  programs are closed, until the next session starts on that PC — and a PC that drops offline for
  a moment keeps its state, so the desk never sees "the games are open again" after a network
  blip. Optionally — Settings › Stations › _Close them automatically when a session ends_,
  **off by default** — the server sends the same command by itself whenever a session expires, is
  stopped or is cancelled. With an empty list the button answers "No programs are listed for End
  Task — add them in Settings › Stations" instead of doing nothing.
  New settings: `stations.end_tasks_exes` (max 60 names), `stations.end_tasks_auto`. New command
  `tasks.end`, new client event `tasks_ended`, new station field `device.tasksEnded`
  (see `docs/network-protocol.md`). Migration `0027_end_tasks.sql` seeds both settings.
- **The countdown widget survives Windows' fullscreen transition (Windows 10/11 fix).** Leaving the
  lock screen is asynchronous on Windows: the shell could restore the window's old rect after the
  widget geometry was applied, leaving the countdown off-screen or behind the desktop — the widget
  simply never appeared. The native shell now re-applies the widget geometry and the topmost flag
  once the transition settles, and the client watches its own window size: if it is not the size it
  asked for, it asks again until it is (self-heals within a second).
- **The PC locks the moment it is switched on.** Windows holds Run-key autostart apps back for up
  to 10 s after logon (`StartupDelayInMSec`), which showed the desktop — taskbar included — before
  the lock screen. The installer and the client now set that delay to 0, and the taskbar auto-hides
  for the whole time the PC is locked (back the moment it is unlocked). The installer refuses
  Windows 7 / 8 / 8.1 with a clear message: a WebView2 application cannot run there, so the client
  supports **Windows 10 and Windows 11**.
- **Station dialog opens Standard, with everything else one click away.** The dialog now starts
  on a few short facts — status, the session panel, the PC and its command buttons — and an
  **Advanced** button next to _Close_ reveals what the desk rarely needs: device facts, hardware,
  Wake-on-LAN, token actions and the connection log. The connection log is only fetched in the
  advanced view, so the dialog opens instantly.
- **Archive PC: a station can leave the floor without losing its money history.** _Archive PC_
  (with a mandatory written reason) takes the station off the map and revokes its PC, so the same
  machine can be paired again — as new, or under another name — while sessions, sales and the
  connection log stay on record. Archived PCs are hidden by default and return with the
  _Show archived_ toggle, greyed and dashed on the map; _Back to the floor_ restores one.
  _Delete_ now also asks for a reason (kept in the audit log), revokes an approved device first,
  and stays refused for stations with session history — those are archived instead. _Revoke_ is
  unchanged. New endpoints `POST /stations/:id/archive`, `POST /stations/:id/unarchive`,
  `GET /stations?includeArchived=true`; migration `0028_archive_station.sql`.

## [0.16.1] - 2026-10-13

Update both apps: **Update** in LIKApcs (Admin) first (server fix; no new migration), then the
gaming PCs (the Client is unchanged in behaviour and is rebuilt only so both installers carry the
same version). Covered by tests (shared 61, server 224 incl. the new concurrency test, admin 40,
client 48) and the browser smokes `multistart` (14 checks), `debts1click` (10), `orderbill` (12),
`display` (28).

### Fixed

- **Several PCs on one tab at once no longer fail.** Starting many PCs together with _Pay
  later_ or _Balance_ for the same customer (new in 0.16.0) started only one of them — the
  parallel starts deadlocked in the database on the receipt number, and the others came back
  with a server error. The same crossing could hit two sales on the same customer's tab at the
  same moment (a PC order and the POS, two cashiers). Every money movement of a customer now
  takes the customer row first, so such transactions queue behind each other; a new server test
  starts 4 PCs × 4 rounds in parallel and mixes concurrent sales, top-ups and repayments
  (`customer-concurrency.test.ts`).
- **Customer display: "Thank you" stays.** After the payment the display went back to the sale
  lines until the cashier pressed _Finish_ (or the 5 s auto-finish) and only then showed the
  thank-you screen for the rest of its 8 s. It now switches to "Thank you" the moment the payment
  is done and stays until a new cart starts or the 8 s pass.

## [0.16.0] - 2026-10-13

Update both apps: **Update** in LIKApcs (Admin) first (server: new endpoint
`POST /customers/:id/debts/reschedule`; no new migration), then the gaming PCs (the Client shows
the total to pay after an order is accepted on the bill). Covered by tests (shared 61, server 222,
admin 40, client 48) and the browser smokes `display` (35 checks), `bulkstart` (12), `custdebts`
(12) and `billtotal` (12). The customer display window placement (Rust) is compiled for the first
time by this release — see the release notes if it misbehaves on a given monitor setup.

### Added

- **Customer display (Ekrani i klientit).** A second window of LIKApcs for the monitor turned
  towards the customers (Settings › POS & Printing › _Customer display_, chosen per PC: on/off,
  monitor, _Open now_). It opens full screen on the chosen (or the first other) monitor and adapts
  to any screen from 480p to 1080p, horizontal or vertical — the layout follows the size and
  orientation live. While nothing is sold it plays the ads program (the same albums / slides /
  intervals as the PCs, grid pages re-flow 3×2 → 2×3 upright, boards use two columns only when
  there is room); during a sale it shows the lines (small square product photo, name, qty ×
  price, line total — the last change highlighted), subtotal / discount / total and the
  customer's debt and balance; during the payment it shows cash handed over, balance used, what
  goes on the tab and the **change** live as the cashier types; after the payment a "Thank you"
  screen with total, paid and change for 8 s, then back to the ads. The window is a dumb screen:
  the main window pushes everything over Tauri events / `BroadcastChannel`, so it holds no
  token and never talks to the server. New endpoint `GET /ads/feed` (any signed-in user) and
  admin event `ads.changed`; the slideshow page builder moved to the shared package
  (`planAlbums` / `buildProgram`) so PC and counter play the same program. _Note: the native
  window placement (Rust) is built only by the release pipeline — it is verified with the 0.16.0
  installers._
- **Start several PCs with a payment step.** Selecting more than one free PC and pressing _Start_
  now offers the same payment methods as a single PC — Cash (with change), **End Pay**, Balance,
  Pay later. Every PC is quoted by its own pricing rule first; the step lists the bills per PC
  and the sum; one amount handed over is split per session (non-cash tenders first, then cash),
  so each receipt carries exactly its own price and the only change is the cashier's (shown in
  the toast). Open time still starts right away.
- **Customers › one-click debt actions.** In the customers list (next to the amount owed) and in
  the customer dialog: **Pay all debt** (the collect dialog pre-filled with everything owed →
  Enter) and **Extend due date** for every open debt of the customer at once (date, +7 / +14 /
  +30 chips, optional note; logged per debt). The Debts page offers _Extend all (n)_ next to
  _Collect all (n)_. New endpoint `POST /customers/:id/debts/reschedule`
  (`customers.manage`).
- **Total to pay on the PC after an order is accepted.** When the desk accepts an order _on the
  bill_, the PC widget's money line switches to the whole amount now due at the desk — PC time
  (running / reserved; nothing for prepaid) **plus** the orders on the bill — and pulses for a
  moment as "Total to pay"; the order panel shows the breakdown (PC time, orders on the bill,
  total). The Admin accept dialog previews the same bill (PC time so far, orders already on the
  bill, this order, total) before the staff confirm.

### Changed

- **"Pagesë në fund"** is the Albanian label of End Pay everywhere in LIKApcs (English keeps
  _End Pay_); open time is "Kohë e hapur (paguan sipas orës në fund)".
- **English first.** LIKApcs opens in English on a PC that has not picked a language yet (EN / SQ
  in the top bar, remembered per PC); the business language in Settings › Locale is now called
  _Customer language_ and drives receipts, the PC lock screen and the customer display only.
- Customer display: the window re-introduces itself when the register window is reloaded, keeps
  a slow heartbeat, text-only slides are centred, and the sale summary carries the clock.

## [0.15.0] - 2026-10-13

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0026 `import_runs`,
`import_links`, backup kind `pre_import`), then the gaming PCs. The Client is unchanged in
behaviour; it is rebuilt only so both installers carry the same version. Covered by tests (shared
61, server 222 incl. 6 search + 6 import, admin 35, client 36) and the browser smokes `search`
(20 checks) and `import` (22 checks: unknown file refused, preview, test run writes nothing,
import, pre-import backup listed, second run adds nothing, imported customer found by search).

### Added

- **Global search (Ctrl+K).** The command palette now searches the whole database, not only
  pages and PCs: receipts (`R-`), refunds (`K-`), invoices (`F-`), purchases (`B-` and the
  supplier's invoice number), customers (name, phone, e-mail, code, PC username), products (name,
  SKU, barcode — a scanner works straight into the box) and stations. Results come grouped with
  the number, the amount / stock and the date; a document number typed in any spelling
  (`R-2026-000123`, `r123`, `R2026000123`) is recognised and placed first. Enter opens the
  record on its page (sale detail, refund → its sale, invoice document, purchase, customer,
  product editor, PC). Every kind is filtered server-side by the user's permissions. New endpoint
  `GET /search` (shared `SearchHit` / `SearchResponse`); pages accept `?open=<id>` deep links.
- **Import from another program (LIKApos Pro).** Backups → _Import from another program_: pick
  the LIKApos Pro backup (.json); the wizard recognises it, previews what it contains (products &
  categories, customers with their PC login, open debts, sales history, expenses — with counts,
  amounts, date ranges and notes about what cannot be mapped 1:1), lets you choose what to bring
  over, runs a **test run** that does the whole import and rolls it back, and only then imports —
  after an automatic `pre_import` backup, in one transaction. Mapping: float euros → cents, stock →
  opening-stock movements, product pictures downloaded from the links in the background, card
  barcodes → customer codes, PINs (≥ 4) → PC login, debts → open receivables (linked to the
  imported sale when present), sales → completed receipts with cash/credit payments and refund
  status (no R-numbers, no stock changes, TXN kept in notes), expenses → new categories named
  like the old ones. Every record is linked to its external id (`import_links`), so running the
  same file twice only adds what is new. Staff accounts, cash-drawer log, audit/portal logs,
  loyalty points, supplier orders and settings are never imported. Migration 0026
  (`import_runs`, `import_links`, backup kind `pre_import`); endpoints `POST /imports/analyze`,
  `POST /imports/run`, `GET /imports/status`.

## [0.14.0] - 2026-10-13

Update both apps: **Update** in LIKApcs (Admin) first (server + migrations 0024
`orders.locked_screen` and 0025 end-pay columns on `gaming_sessions`), then the gaming PCs. Older
0.13.0 clients keep working: they ignore the locked-screen menu flag and show an End Pay session as
a plain countdown without the money line. Covered by tests (shared 61, server 205, admin 35,
client 36) and the browser smokes `lockscreen` (34 checks) and `endpay` (41 checks: method order,
start without payment, add time on the bill, early end capped + "Collect later", strip on Stations
and home, tile badge, Collect with receipt, exactly once, expiry, Waive).

### Added

- **End Pay — a third way to bill a PC.** After choosing the time, the payment step offers
  **Cash · End Pay · Balance · Pay later** (in that order): End Pay starts the session for the
  chosen time with nothing paid now. The tile and the session panel show _End Pay_ and _Due at the
  end_; **Add time** grows the bill without a payment dialog; Cancel is allowed (nothing was
  taken). When the time runs out the PC locks and the bill appears under **"To collect"** (strip
  on the Stations page and the home page, badge on the tile); stopping early charges the used time
  but **never more than the reservation**, either paid on the spot or parked with **"Collect
  later"**. **Collect** is the usual tender panel (cash with change, balance, pay later, discount /
  **Waive** for `pos.discount`), includes drinks ordered from the PC "on the bill", prints the
  receipt and is exactly once on the server (`POST /sessions/:id/collect`, 409 when already paid).
  The PC's widget reads _Pay at the end · amount_ instead of _Paid_. API:
  `billingMode: 'endpay'`, `GET /sessions?awaitingPayment=true`, `StationSummary.awaitingPayment`,
  client `billing.dueCents`, audit `session.collect`.
- **Menu on the locked screen.** With Settings › Client screen › _Orders on the locked screen_ on,
  a PC without a session shows the **Menu** button too: the customer logs in (username + PIN) and
  orders to pay at the desk; staff accept / prepare / pay them like session orders. Orders of an
  ended session stay visible on the PC for a short privacy window only.
- **Customer login with one click** on the lock screen (small _Client_ button), a quieter
  administrator word on the lock screen, and the **likaapps.com** link with the version in the
  Admin sidebar, login page, Settings › About and Updates (opens in the system browser).

## [0.13.0] - 2026-10-13

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0023 — `station_orders.prepared_at / prepared_by`,
`station_order_items.verified_milli / verification`, setting `orders.scan_check`), then the gaming
PCs. Older 0.12.x clients keep working: they ignore `preparedAt` and show the designs they do not
know as _Detailed_. Covered by tests (shared 61, server 199, admin 35, client 35) and the browser
smoke `prepare` (38 checks: scan per unit, wrong product / unknown code refused, manual confirm,
skip + prepare later, exactly once, setting off, PC flash, 1:1 tiles, live design switch, hover
tray).

### Added

- **Thirteen widget designs — "Dizajni".** Settings › Client screen shows a gallery of all designs
  with a description, drawn exactly as the PC draws them (one shared stylesheet, mirrored by
  `apps/likapcs-admin/scripts/sync-widget-css.mjs`, checked by `pnpm lint`): _Detailed_ (as
  before), _Minimal_, **Minutes only**, **Minutes + money**, _Compact_, _Pill_, _Ring_, _Dot_,
  _Strip_, _Digital_, _Glass_, _Neon_ and _Ticket_. Seven of them are see-through (the widget
  window itself is transparent — only the pill / ring / dot floats over the game), the small ones
  show just the whole minutes left ("23 min", seconds under a minute). The PC sizes its window to
  the design's footprint (×3 sizes, window `transparent`, no system border / shadow) and the
  desktop preview follows the picked design and corner.
  Shared: `widget-designs.ts` (traits + footprints) with tests.
- **Hover-revealed actions on the widget.** _More time_, _Pause_ and _Order_ are no longer pills
  permanently on the widget: they slide out on an opaque tray when the pointer enters the widget
  and hide 1.5 s after it leaves — nothing can be pressed by accident (the hidden tray does not
  take clicks), the widget stays as small as its design. Designs without text switch to _Detailed_
  for as long as something must be read (a notice, an order flash, offline).
- **Order panel with small 1:1 photos.** The PC's order menu is a grid of small square product
  tiles (photo, name, price, quantity stepper on the tile) that scrolls on its own; pictures load
  lazily.
- **Preparation check after Accept (barcode).** With `Settings › Stations › Scan check after accepting` on
  (default), accepting an order opens _Prepare order #n · PC_: every line is scanned with the
  barcode scanner **one scan per unit** — the right product and the exact quantity are enforced
  (a product outside the order, an unknown code or an extra scan of a complete line is refused
  on the spot) — and every line can be **confirmed without scanning** instead; the whole check
  can be skipped (`Esc`) and done later with **Prepare** on the Orders page. When it is finished
  the server stores what was verified and how (`POST /orders/:id/prepare`, exactly once, audit
  `order.prepare`), the Orders page shows _Prepared_ and the PC flashes _"Prepared — coming to
  you now"_.
- **Stations › PC detail, compact.** The client-device section is a small strip (status, version,
  IP, last seen) without empty space; the connection log shows the last 8 events with **Show
  more** (`GET /stations/:id/connection-logs?limit=`).

### Fixed

- **Settings switches moved the page (really fixed).** The 0.12.0 fix did not cover every path: a
  switch was still a hidden checkbox and the browser scrolled it into view when it took the focus,
  so the preview on _Client screen_ jumped up. `Switch` is now a real `<button role="switch">` —
  nothing hidden to scroll to; verified in the browser (13 switches, 0 jumps). Please confirm in
  the app on Windows.

## [0.12.0] - 2026-10-12

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0022 — table `ad_albums`,
`ads.album_id`), then the gaming PCs. Older 0.11.x clients keep working — they play the flat list
(album by album, with the single layout) until updated. Covered by tests (shared 56, server 198,
admin 35, client 29) and the browser smoke `albums` (35 checks: Admin chips / dialog / per-row box,
client playing album 1 as a 2×2 grid completely, then album 2 as big photos, then the loop; album
off; delete = ungroup).

### Added

- **Ad albums — "Albumet".** The lock-screen slideshow can now be split into albums (Album 1,
  Album 2, …), each with **its own look**: layout (one slide / big photo / grid / menu board), grid
  size, picture fit, caption position, slide style, seconds per page and shuffle — every option can
  stay "as in Settings", so an album overrides only what it needs. The PCs play the albums **one
  after another**: album 1 completely (every grid page / slide), then album 2, … and start over;
  slides in no album play first with the Settings look, so nothing changes until you create an
  album. In LIKApcs › Ads: an **Albums** bar above the list (chips numbered in playback order with
  the look summary and slide count — click to filter, the gear to edit), **New album** dialog
  (name, look, seconds, order, play earlier / later, on/off, delete), an **Album** box on every row
  (and in the slide dialog) to move a slide, drag a slide onto an album chip, and new products /
  slides added while an album is selected go straight into it. Switching an album **off** takes all
  of its slides off the PCs at once (state _Album off_); deleting an album only ungroups its slides.
  Server: `GET/POST /ads/albums`, `PATCH/DELETE /ads/albums/:id`, `PUT /ads/albums/order`,
  `PUT /ads/album` (move slides), `albumId` on ads and bulk adds; `GET /client/ads` adds `albums`
  (grouped, in playback order) next to the flat `items`; every album change pushes `server.display`.
  Client: the slideshow builds one programme from all albums — page-level look classes live on each
  layer, so a grid page and a big photo cross over cleanly; `data-album` / `data-albums` /
  `data-layout` on the frame for tests.

### Fixed

- **Settings › Client screen jumped to the top.** Clicking any switch on the _Client screen_ tab
  (and, less visibly, on every other settings tab) scrolled the whole Admin window so that the page
  header with **Save** disappeared and the changes could not be saved. The hidden checkbox behind a
  switch was absolutely positioned without a positioned parent, so it escaped the scrolling content
  area and stretched the document; focusing it on click made the browser scroll the window. The
  switch now anchors its own checkbox and the content area is positioned, so nothing can escape it
  again (`apps/likapcs-admin/src/styles/app.css`).

## [0.11.0] - 2026-10-12

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0021 — running balance on
`customer_ledger`, new payment / cash-movement kinds, permissions `wallet.topup` / `wallet.refund`,
setting `wallet.enabled`), then the gaming PCs. Older 0.10.x clients keep working — they just do not
show the balance until updated. Covered by unit / integration tests (shared 56, server 197, admin 35,
client 25) and the browser smokes (`wallet` 41, `debts` 28, `sessionpay` 24).

### Added

- **Customer balance — "Balanca".** A regular customer can pay money in advance; it sits on their
  name and is spent on anything: PC time (session start, extension, end bill), drinks and snacks at
  the POS, "pay now" orders and open debts. In LIKApcs: **Customers › customer › Top up** (amount +
  cash handed over → change; cash goes into the open shift) and **Pay out** (owner / manager
  correction path, needs `wallet.refund`); the list has a _Balance_ column and every customer chip
  (POS, station dialog, pickers) shows the balance. Every payment dialog gains a **Balance** chip
  that pre-fills what the balance can cover and asks for cash only for the rest; refunds of a sale on
  a customer's name can go back onto the balance; debt repayments can come from it. The cash shift
  shows top-ups and pay-outs on their own lines. Master switch: Settings › POS › _Customer balance_
  (`wallet.enabled`). The server locks the balance row per transaction, never lets it go negative
  (`409 wallet_insufficient` with the real figure), refuses the tender when the feature is off
  (`403 wallet_disabled`) and audits top-ups / pay-outs.
- **The customer sees their balance on the PC.** LIKApcs-Client shows **Your balance** first thing
  after the customer signs in (with the open debt, if any), a green balance pill in the countdown
  widget while the session's customer has money on the account, and the balance in the order panel.
  A top-up at the desk reaches the PC within a second (`server.customer` push); the PC also re-reads
  it on session start and reconnect (`GET /client/customer`).
- **Full account statement per customer.** Customers › customer › **Account**: every receipt (POS,
  session bills, orders) with date and time, what was bought, how it was paid (cash / balance / pay
  later), and — for receipts sold on credit — whether the debt is still open, partly paid, **paid
  later on which day**, or written off; plus refunds, debt repayments (with the receipts they
  settled), balance top-ups and pay-outs. Filters _All / Receipts / Unpaid / Repayments / Balance_,
  a totals strip (spent, paid in cash, from the balance, taken on credit, debts repaid, still owes,
  play time, customer since), paging, and a click on a receipt opens it. The **Balance** tab is the
  ledger with the running balance after every entry.

### Changed

- Escape in a dialog opened from inside another (a receipt from the statement, a payment from the
  station dialog) now closes only the top one.
- `sessions.methods.wallet` is labelled _Balance_ / _Balanca_ on receipts and in payment lists.

## [0.10.0] - 2026-10-12

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0020 — new tables
`station_orders`, `station_order_items`, new columns on `gaming_sessions`, `products` and `ads`),
then the gaming PCs (self-update or **Update clients**). Older 0.9.x clients keep working — they do
not show the paused cover, the **Order** pill or the new slide styles until they are updated.
Covered by unit / integration tests (shared 56, server 183, admin 35, client 25) and the browser
smokes (`pauseorders` 65, `ads` 55, `screen` 35, `clientscreen` 31, `requests` 58, `sessionpay` 24).

### Added

- **Pause really pauses the PC.** When the staff pause a session in LIKApcs (or the connection
  grace period pauses it), LIKApcs-Client now **covers the whole screen** with a _Session paused_
  cover: who paused, the frozen timer, and a big **Resume** button. The customer can also pause
  from the widget (**Pause** pill) and a customer pause ends by itself after
  `sessions.pause_max_minutes` (default 15, `0` = never) so time cannot be parked for free. Both
  switches live in Settings › Stations › _Pause_; the station dialog shows who paused and the
  automatic-resume countdown.
- **Orders from the PC ("Porosit").** During a session the customer presses **Order** in the
  widget and picks drinks / snacks from the menu the owner curated (Products › _On the PC menu_
  switch, or **Orders › Menu** to pick and sort everything at once). Prices are frozen on the order
  (promo-aware, the POS price); an optional note can be added. In LIKApcs the order arrives
  instantly (bell + badge + the new **Orders** page): **Accept — pay now** records a normal POS
  sale, **Accept — on the bill** settles it together with the session (the lines join the
  session's sale when it ends; the end-session dialog shows _Time + Orders_), **Reject** sends a
  reason the PC shows. Stock is deducted only when sold / billed; money moves only through
  `sales` / `payments`. Settings › Stations › _Orders_: on/off, allow note, default settlement.
- **Ads v2.** Per-slide **style** (_poster_ edge-to-edge photo, _hero_ picture + text, _split_
  half/half, _banner_ strip — owner default in Settings › Client screen), **accent colour**,
  **call-to-action** line, **weekly schedule** (weekdays + a daily time window that may wrap
  midnight), **rotation weight** (1–3), **per-station targeting**, **video slides** (upload or
  link, ≤ 80 MB, served by the server), **"ends in …" countdown** on promos, **shuffle**, two new
  transitions (_flip_, _blur_), a new **menu / price-board layout**, a live style-aware preview in
  the ad dialog and **Duplicate** for product ads. The PC re-fetches the list exactly when a
  schedule or promo flips (`nextChangeAt`).

### Changed

- `GET /client/ads` now returns `{ items, nextChangeAt }`; `AdSummary.stationIds` is always an
  array; `session.pause` carries `pausedBy` / `autoResumeAt`; welcome carries open `orders`; new
  `server.order` push. New device routes: `/client/menu`, `/client/orders*`,
  `/client/session-pause`, `/client/session-resume`. New Admin routes: `/orders*`,
  `/catalog/menu`, `/ads/:id/video`, `/ads/:id/duplicate`. Details in
  `docs/network-protocol.md`.
- The _Big photo_ slideshow layout keeps its meaning: its slides default to the new _poster_ style
  (an ad's own style still wins). _One slide (card)_ follows the owner's default style.
- A session that ends by itself (prepaid time over) or is cancelled leaves its accepted "on the
  bill" orders open on the **Orders** page, so the desk can collect or void them — nothing is
  billed silently.

### Fixed

- Ads: the _banner_ style rendered its text off-screen on text-only slides and squeezed the title
  next to the picture; the category chip of every style floated out of place. Rewritten layout:
  picture tile on the strip's left edge, text in the middle, price / countdown on the right.

## [0.9.0] - 2026-10-12

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0019), then the gaming
PCs (self-update or **Update clients**). Older 0.8.x clients keep working — they simply do not show
the new _Client_ button until they are updated.

### Added

- **Customers sign in on the PC and ask for time** (Settings › Stations › _Customer requests_,
  on by default):
  - **Customers › PC login:** give any registered customer a username and a PIN of 4+ characters
    (e.g. `lika` / `1998`). The PIN is hashed and never shown again; the login can be switched off
    or removed; the list shows a small badge with the username. Usernames are unique
    (case-insensitive) and freed when a customer is archived.
  - **On the locked PC** a small, deliberately quiet **Client / Klient** button in the corner
    (a left click elsewhere still opens the staff login). The customer signs in, picks a quick
    duration (**30 min / 1 h / 2 h / 3 h** by default, with the price under the station's pricing
    rule) or one of the gaming packages, and sends the request. Wrong PINs lock the login after the
    same number of attempts as staff accounts; the PC shows the server's answer only.
  - **In LIKApcs** the request arrives instantly: a **bell** in the top bar (count, sound — can be
    muted, toast), a badge on the PC tile and a banner in the station dialog. **Approve** opens the
    usual _Start session_ form **pre-filled** with the duration/package and the customer — pick the
    payment, press Enter, the PC unlocks. **Reject** asks for a short reason (quick chips: _PC
    reserved_, _Closing soon_, _Unpaid debt_, _Come to the desk_) that the customer reads on the PC.
  - **More time during a prepaid session:** a **+ time** button in the countdown widget lets the
    signed-in customer ask for an extension; approving opens the _Extend_ dialog pre-filled.
  - Requests **never expire** — they wait until someone answers, the customer cancels, or the
    server cancels them with a reason the PC explains (staff started a session by hand, the session
    ended, the PC was taken out of service). One request per PC at a time; approval is bound to the
    session transaction, so a request can never be approved twice.
  - New permission use: approving/rejecting needs `stations.control`; viewing needs
    `stations.view`. Audit entries: `customer.login`, `request.create`, `request.approve`,
    `request.reject`, `request.cancel`.

### Changed

- Archiving a customer now also removes their PC login (the username becomes available again).
- Disabling a station cancels its waiting customer request (`station_disabled`).

### Server / protocol

- Migration **0019**: `customers.login_username / login_password_hash / login_enabled /
  login_failed_count / login_locked_until / last_login_at`; new table `session_requests`; settings
  `requests.enabled`, `requests.quick_minutes`.
- New routes `/client/customer-login`, `/client/customer-logout`, `/client/request-options`,
  `/client/session-request(/:id)`, `/session-requests…`; `POST /sessions` and
  `POST /sessions/:id/extend` take `requestId`; `StationSummary.pendingRequest`; admin event
  `request.changed`; client push `server.request`; `server.welcome` carries the pending `request`
  and `display.customerLogin`.

## [0.8.0] - 2026-10-12

Update both apps: **Update** in LIKApcs (Admin) first (server + migration 0018), then the gaming
PCs (self-update or **Update clients**). Older 0.7.x clients keep working — they simply ignore the
new screen options until they are updated.

### Added

- **The locked screen is now fully yours** (Settings › Client screen, everything previewed live
  and pushed to every PC the moment you save — no restart):
  - **Grid sizes** beyond the classic 4-box: 2×2, 3×2, 4×2, 3×3, 4×3 and 4×4 — 4, 6, 8, 9, 12 or
    16 products per page, chosen from a visual picker. Dense grids use smaller type; the rest of
    the ads follow on the next pages.
  - **Full-screen slideshow**: the pictures run edge to edge like a digital-signage display;
    the title, clock, PC code pill and the "This PC is locked" strip float over them as
    translucent overlays — and the pictures keep clear of whatever you leave on.
  - **Every overlay is switchable:** clock & date, title (business name or PC code), PC code
    pill, status strip, page dots & progress bar, category chip. Switch them all off and the
    screen is nothing but the ads; a left click still opens the staff login.
  - **Pictures:** whole picture (default) or **fill the frame**; **gentle motion** (slow zoom) on
    full-screen and filled photos; **name & price at the bottom, at the top or hidden** in the
    big-photo layout.
  - **Background behind the slides:** the seven colour presets (midnight, ocean, sunset, forest,
    ruby, gold, mono) now also colour the lock screen itself.
  - **Scrolling line** at the bottom (up to 200 characters — opening hours, a tournament, a
    promo), seamless loop whose speed follows the length.
  - A thin **progress bar** shows how long the current page stays; the page dots remain.
- Admin: the Settings preview mirrors all of it — full screen, grid size, overlays, caption,
  picture fit, backdrop, ticker — so what you see is what the PCs show.

### Changed

- The welcome / `server.display` payload gained `display.ads.{grid, fullscreen, showClock,
  showBrand, showStation, showStatus, showCategory, showProgress, imageFit, caption, motion,
  background, tickerText}`; defaults reproduce the 0.7.x look exactly.
- Migration `0018_client_screen_options` seeds the thirteen new `client.ads_*` settings
  (schema v18).
- Client: a new page size (layout or grid change) restarts the slideshow from the first page; the
  lock screen's layout can no longer be widened by long content (ticker).

## [0.7.1] - 2026-10-12

Update both apps again: **Update** in LIKApcs (Admin) first (server + migration 0017), then the
gaming PCs (self-update or **Update clients**). The picture fix below needs the 0.7.1 client on
the PC.

### Fixed

- **Ads did not show on the gaming PCs.** The client's content-security policy only allowed
  pictures from the app itself, so product photos coming from the server were blocked on real
  PCs — and because a slide waited for its picture, the slideshow stayed empty. Pictures from the
  server are now allowed, and a slide whose picture cannot be loaded is shown as a text slide
  (name, text, price) instead of being skipped: the screens never stay blank because of a photo.
- A product that is **out of stock no longer disappears** from the screens (most shops do not keep
  exact counts); the Ads page flags it with an "Out of stock" tag instead. Archived products still
  leave the screens by themselves.
- Creating the first ad while the slideshow was switched off now **switches it on** (with a toast)
  — the "OFF" strip is also shown as a warning.

### Added

- **Catalogue browser for ads** ("Add products"): every active product with search, category
  chips, tick boxes, "Select all shown"; one ticked product continues into the details dialog
  (promo price, look…), several are added at once (`POST /ads/products/bulk`). Products that
  already have an ad are marked. "Add all products" now adds every active product, with or
  without a photo.
- **More options per ad:** a short text line under a product's name ("2 for 1 until 20:00"),
  seven background **looks** (midnight, ocean, sunset, forest, ruby, gold, mono) and an own
  **time on screen** (3–120 s; empty = the general interval). The preview and the client render
  them; the client advances slide by slide using each slide's own time.
- **Staff login with the mouse:** a left click anywhere on the locked screen opens the staff login
  (Ctrl+Alt+A still works). Settings › Client screen › "Staff login on the locked PC" can pre-fill
  the username (`client.staff_login_username`) so staff only type the password; the password field
  is focused in that case.
- The client refreshes its ad list every 10 minutes (was hourly) as a safety net behind the push.

### Database

- Migration 0017: `ads.theme`, `ads.duration_seconds`; setting `client.staff_login_username`.

## [0.7.0] - 2026-10-12

Update both apps: run **Update** in LIKApcs (Admin) first — it updates the server and applies
migrations 0015–0016 — then the gaming PCs update themselves (or click **Update clients** in
Stations). Older clients keep working; Wake-on-LAN needs the 0.7.0 client on the PC.

### Added

- **Ads on the customer screens, managed from the Admin (Ads page).** Choose which products the
  locked gaming PCs advertise, give each one a **promo price** (must be below the regular price) and
  a badge ("-33 %" is suggested), schedule it (from / until), switch it on and off, and order the
  slides by drag or arrows. **Custom slides** carry a free title, text and picture (upload or link,
  same store as product photos) for anything that is not a product. The page shows every slide's
  state — live, off, scheduled, expired or unavailable (product archived / out of stock — comes back
  by itself) — with a live preview. The master switch and the look (card / full / grid, interval,
  transition) stay in Settings → Client screen, which now links to the Ads page.
- **A live promo price is charged automatically in the POS.** Tiles and cart lines show the promo
  price with the regular one crossed out; the server itself prices the sale from the live promo
  (`ACTIVE_PROMO_SQL` is the single definition), so no cashier step and no client can bypass it.
  `ProductSummary.promoPriceCents` tells the Admin what is in force.
- **Customer screens render the curated feed**: product slides with badge, promo and crossed-out
  regular price, custom text or picture slides, in all three layouts; any change in the Admin
  reaches every PC within a second (`server.display` push → `/client/ads` refetch).
- **Wake-on-LAN — power on PCs from LIKApcs.** Offline PCs get a **Power on** button (station bar,
  context menu and PC details) and the Stations toolbar a **Power on all (n)**; the **server** sends
  the magic packets from inside the LAN (limited + directed broadcasts + the PC's last IP, ports 9
  and 7, three bursts). The client now reports its physical network adapters (MAC, IPv4, link,
  Windows "wake on magic packet" flag) and the Fast-startup switch, from which the Admin shows a
  readiness badge (Ready / Not ready with the reason / Unknown) and the MAC it will address. **Enable
  Wake-on-LAN** (PC online) sends `wol.configure`: the client switches the adapter flag on and Fast
  startup off — it needs administrator rights, so a UAC prompt may appear on the PC and the outcome
  is reported back and audited. The BIOS/UEFI part cannot be automated; `docs/wake-on-lan.md` walks
  through it per vendor. Everything is permission-gated (`stations.power`) and audited
  (`station.wake`, `station.wake_all`, `station.wol_configured`).
- **Debts need a permission.** New permission **Give debt** (`debts.give`; migration 0015 grants it
  to owner, administrator, manager and cashier). Without it the "Pay later" tender is hidden in the
  POS and at session end, and the server answers `403 CREDIT_FORBIDDEN`.
- **Debts are registered by customer name — from the POS and from the stations alike.** The tender
  panel's customer picker searches by name/phone and creates a new customer inline from just a name
  when nobody matches; session end uses the very same panel as the POS.

### Changed

- The customer-screen slideshow no longer shows "every product with a photo": it shows the ads the
  owner configured. Migration 0016 turns the existing behaviour into product ads (one per active
  product with a photo), so screens look the same right after the update until you curate.
- `GET /client/ads` items now carry `kind`, `body`, `badge`, `oldPriceCents`, and `imageUrl` may be
  `null` (text slide). `hardware` in `client.hello` / `client.event hardware` gained `network[]` and
  `fastStartup`; `STATION_COMMANDS` gained `wol.configure`; new `client.event wol_configured`.
- Settings → Client screen: the ads card is reduced to the master switch, the look and a
  **Manage ads** link; wording updated from "products" to "slides/ads".

### Removed

- Setting `pos.credit_sales` (0.6.0, default off — in practice nobody found it). "Pay later" is
  now governed by the `debts.give` permission; `pos.credit_default_days` stays.

### Database

- `0015_debts_permission.sql` — permission `debts.give` seeded into owner / administrator /
  manager / cashier; setting row `pos.credit_sales` deleted.
- `0016_ads.sql` — table `ads` (product | custom, promo price, badge, schedule, enabled, sort
  order, image key) + carry-over of the 0.6.x slideshow as product ads.

## [0.6.1] - 2026-10-11

### Fixed

- **LIKApcs-Client did not start on Windows (0.6.0 regression).** The hardware sampler was built
  on the UI thread while the app started; on Windows its temperature probe (WMI) initialises that
  thread's COM apartment as multi-threaded, after which the window layer cannot create the lock
  screen (`OleInitialize` → `RPC_E_CHANGED_MODE`) and the process ended before anything was on
  screen. All hardware sampling now lives on two private worker threads that start on first use
  — CPU / RAM / disk on one, the temperature probe on another that only refreshes a cache — and
  the UI thread never touches `sysinfo`. Callers wait with a timeout and fall back to "unknown",
  so a slow sensor can never delay a heartbeat or the lock screen.
  **Gaming PCs that already run 0.6.0 cannot update themselves** (they never get as far as the
  updater): run `LIKApcs-Client-Setup.exe` 0.6.1 on each of them once — pairing, settings and
  autostart are kept and the PC reconnects by itself. PCs still on 0.5.1 update on their own.

### Added

- **Client start-up safety net.** Anything fatal is appended to
  `%LOCALAPPDATA%\LIKApcs-Client\crash.log`, the kiosk policies (Task Manager) are undone so
  the machine is left usable, and a message box tells the staff where the log is. A missing
  Microsoft Edge WebView2 Runtime (Windows 10 images that never got the Edge updates, or an
  offline install) is reported in plain words with the two ways to fix it instead of a silent exit.
- Hardware specs reach the Admin even when the PC finishes reading them after its first hello
  (`client.event` `hardware`; the Admin's specs strip updates live).

### Changed

- Client: drag-and-drop on the lock-screen window is disabled (nothing ever used it; one OLE
  dependency less on the UI thread).
- Temperatures are read between heartbeats; the first heartbeat after start reports none and the
  next one carries the reading (when the machine exposes any — most consumer Windows PCs do not).

## [0.6.0] - 2026-10-11

### Added

- **"Pay later" — customer debts (borxh).** Off by default (Settings › Point of sale › _Allow
  "pay later"_). When on, every payment offers a **Pay later** tender for a selected customer:
  the part not paid now becomes a debt with a due date (pre-filled from _Default due date_,
  editable), the sale completes normally (stock, receipt, revenue) and the drawer is untouched.
  Customers can carry a debt limit (0 = none); blocked customers get no credit; the server is the
  authority for both. New **Debts** page (Finance): open / overdue / due today totals, filters,
  search by customer, phone or receipt; **Collect** takes a full or partial repayment (cash with
  change, or card when enabled), **Collect all** settles a customer's debts oldest-first from one
  amount; detail shows what was bought and every repayment; new due date (`customers.manage`);
  write-off with a reason (new `debts.write_off` permission — owner, admin, manager). Overdue
  count shows as a badge on the nav item. Customers show _Owes_ in the list and detail; the
  receipt and the "sale completed" screen print the debt and its due date. Cash shift totals break
  repayments out as _debt payments_. Migration `0013` (`customer_debts`, `debt_payments`).

- **Sessions pay like the POS.** Starting a prepaid session, extending it and ending a postpaid
  one use the same tender panel as a sale: cash with change suggestions (only the net cash reaches
  the drawer), card when enabled, **Pay later** on the session's customer when enabled (a walk-in
  can be attached to a customer right at checkout). The quick start from the map picks the time
  first and takes the money second; "open time" starts at once. After each payment the same
  "Payment recorded" screen as the POS shows the change or the debt and its due date, with
  Print / Finish and the auto-finish countdown. Ending a postpaid session **stops the clock the
  moment the checkout opens** — the amount quoted to the customer is the amount billed while the
  money is counted (server-bounded: at most 10 minutes back, never while paused). New
  `GET /sessions/:id/receipt` (stations.control). API: `payments[]` on start / extend / end,
  `stoppedSecondsAgo` and `customerId` on end, `payment` in every session mutation response; the
  single `paymentMethod` field keeps working.

- **PC hardware at a glance.** Clicking a PC on the Stations map shows a compact specs strip
  under its name — _i5-12400F · RTX 3060 · 7.9/16 GB · 45 °C · 12 % CPU_ — and the station detail
  dialog gets a full _Hardware_ block (processor with cores/threads, graphics card(s), memory in
  use, disk free, CPU load, CPU/GPU temperature, Windows version) with small load bars. The client
  reports the facts once at connect (`client.hello.hardware`, stored in `station_devices.hardware`)
  and the live load with every heartbeat; whatever the PC does not expose shows as "—" — nothing is
  guessed (temperatures in particular are rarely available on consumer Windows). Migration `0014`.

- **Client screen settings** (Settings › _Client screen_, with a live preview of both the lock
  screen and the session widget):
  - **Countdown widget:** _Minimal_ (one calm line — `PC 01 · 23 min · 1.50 €`) or _Detailed_
    (timer, label, progress bar); _Small / Normal / Large_; any of the four screen corners; optional
    money line — the amount **paid** for a prepaid session or the running amount **to pay** on
    open time (derived on the PC from the server's own terms and a billable-seconds snapshot,
    frozen while paused; the server still bills).
  - **Lock-screen title:** the business name or the PC code (e.g. _PC 01_) top-left.
  - **Product slideshow on the locked PC:** in-stock products that have a photo, _one product
    (card)_, _full-screen photo_ or _classic box (4 products)_; slide left / right, fade or zoom;
    3–120 s per slide; prices on or off. Pictures are decoded before a slide may show and two
    layers cross over with GPU transforms only, so there is never an empty frame or a half-loaded
    photo. Off by default. New device endpoint `GET /client/ads`.
  - Every change reaches all connected PCs the moment it is saved (`server.display` push) — no
    reconnect, no restart; the widget even moves to its new corner during a session.

### Changed

- **POS — Enter pays.** Enter anywhere on the POS page (nothing focused, a tapped product tile,
  the empty search field) opens the payment; Enter in the payment completes it; Enter on the
  completed screen starts the next sale. F6 / F8 keep working as silent aliases. Enter in a field
  that has text keeps its own meaning (search / quantity), and a scanner burst is never mistaken
  for the pay key.
- **POS — smarter cash suggestions.** The fixed 5 / 10 / 20 / 50 row is replaced by the
  denominations a customer plausibly hands over for _this_ total, from 0.50 € to 50 € (0.20 → 0.50,
  1, 2, 5…; 2.50 → 3, 4, 5, 10…; 7.30 → 7.50, 8, 10, 20, 50), plus _Exact_.
- The payment UI is now one shared tender panel (POS and session bills), so cash, card, split and
  pay-later behave the same everywhere.
- Cash shift summary lists _Debt repayments (pay later)_ as its own drawer line.

## [0.5.1] - 2026-10-11

### Changed

- **Client — clean lock screen.** The footer line (`LIKApcs Client <version> · <PC name> ·
  Ctrl+Alt+S settings · Ctrl+Alt+A staff unlock`) and the connection dot are gone; the lock screen
  shows only the business name, the clock, the station and the status card. The shortcuts are
  staff knowledge (Admin → Settings explains Ctrl+Alt+A; the client's own settings panel still
  opens with Ctrl+Alt+S). The only element that can appear at the bottom is a small amber pill
  _"No connection to the server — reconnecting…"_ while the server is unreachable, so staff see
  the problem at a glance.
- **Client — never a "program".** The window is a tool window in every mode (`skipTaskbar` from
  the first frame, kept across lock screen / countdown widget / settings panel): no taskbar
  button, nothing in Alt+Tab — the tray icon is the client's only presence. The window still
  cannot be closed or minimised while locked.
- **Client — settings flyout from the tray.** The settings panel opens as an always-on-top flyout
  next to the tray icon (anchored to the click, kept inside the work area of that monitor, DPI
  aware; falls back to the centre of the screen when no monitor is known) instead of a centred
  window. Ctrl+Alt+S opens the same flyout in the tray's usual corner. The flyout keeps its 1px
  edge so it stays readable over any desktop.

### Fixed

- **Client — left click on the tray icon did nothing during a session.** The tray listener was
  registered once with the state of the first render (locked), so during a customer session or a
  staff unlock it never asked the native side to grow the 300×96 countdown widget into the panel;
  the panel was marked open but nothing was visible. The handler now reads the live agent
  snapshot, and a left click **toggles** the panel (open → close); a Windows double click is
  coalesced into one toggle.

## [0.5.0] - 2026-10-11

### Added

- **Editable role permissions — hide the Dashboard (revenue, profit, investments) from workers.**
  _Employees → Roles & permissions_ is now a live matrix: tick or untick a box to change what a
  role may do; each change is saved at once (`PUT /roles/:id/permissions`, audited as
  `role.permissions_update`) and applies to signed-in staff immediately — the server resolves
  permissions per request and pushes a `permissions.changed` event so every open Admin re-reads
  `/auth/me`, hides the menu entries it lost and leaves the page it may no longer see. Guard rails:
  the Owner role is immutable (always every permission — the recovery path), a user may only edit
  roles below their own, and may only grant permissions they hold themselves. Every permission
  shows a plain-language name next to its code (EN/SQ). Staff without `dashboard.view` land on the
  first page they are allowed to use (Stations, POS, …) instead of the Dashboard.
- **Full screen for the whole Admin app.** **F11** or **F12** (and a new top-bar button) switch the
  desktop app to true full screen — no taskbar, no title bar — and back; the choice is remembered
  and restored at the next start. In a browser the same keys use the browser's full-screen mode.
- **Stations map help popover.** The mouse/keyboard instructions left the action bar; a small
  **?** button opens a compact cheat-sheet (double-click/Enter, right-click, box/Ctrl/Shift
  selection, Ctrl+A, arrows, Esc, F9). The empty action bar now just says _Select a PC_.

### Fixed

- **Pricing rules and packages that "would not save".** The _Save_ button was silently disabled
  whenever the form was incomplete (a time window with only _From_ filled in, a rate such as
  `1.500`, a cleared numeric field, no weekday) and server-side validation errors for fields
  without a message slot were swallowed, so nothing happened and nothing explained why. _Save_ is
  now always active: pressing it (or Enter in any field) runs the same validation as the server and
  marks every offending field with a message in the user's language, scrolls to the first one, and
  any server error — field-level or general — is shown in the dialog. Dialog bodies scroll on small
  screens so the footer with _Save_ can no longer be pushed off-screen.

## [0.4.0] - 2026-10-11

### Added

- **Select several PCs on the map.** Drag a box on the floor map (rubber-band), Ctrl+click to add
  or remove, Shift+click (or Shift+arrows) for a range in display order, Ctrl+A for every visible
  PC, Esc or a click on the background to clear. The action bar turns into a group view
  (_N PCs selected_ with their codes) and _Start_, _Lock/Unlock_, _Message_, _Restart_ and
  _Shut down_ go to every selected PC in parallel — the button labels count the PCs that will
  actually receive the command (online ones). One toast sums the outcome and names the PCs that
  failed. _Start_ opens one quick-start dialog for the whole group (each PC is billed by its own
  pricing rule and gets its own idempotency key); the right-click menu on a selected PC keeps the
  group. Actions that need a bill — _Stop_, _Add time_, pause/resume, cancel, details — stay
  single-PC and say so in their tooltip.
- **One click between Gaming Stations and the POS.** A _Stations | POS_ switch sits in the top bar
  of every page (for users allowed on both) and **F9** flips between the two from anywhere. The open
  sale now lives outside the POS page (`PosCartProvider`), so the cart, the customer and a resumed
  parked sale survive the trip — and any other navigation — until the sale is paid, parked or
  cleared; it is dropped on sign-out.
- **Setup wizard suggests `admin` / `admin`.** The owner step comes pre-filled with _Administrator_
  / `admin` / `admin` (editable, with a note that says the default login out loud and turns green
  once custom credentials are typed). Nothing is created until the form is submitted and there is
  no hidden built-in account; existing installations are untouched (`Employees` page or
  `create-admin` remain the recovery paths).

### Changed

- **Product photos on POS tiles are small squares** (48 px, 40 px on narrow windows) beside the
  name instead of a 16:9 banner across the tile; long names wrap up to three lines next to the
  photo and never distort it. Tiles without a photo are unchanged.

### Tests

- `apps/likapcs-admin/src/lib/map-selection.test.ts` covers zone ordering, Shift ranges, Ctrl
  toggles, marquee geometry and bulk summaries (admin: 27 unit tests). New browser smoke
  `LIKApcs-smoke/phase8d.mjs` (32 checks) drives three simulated online client PCs through
  marquee / Ctrl / Shift / Ctrl+A selection, bulk message + lock (each PC acknowledges exactly
  one command), a two-PC quick start, the F9 round trip with a full cart, the square tile
  geometry and the wizard defaults on a fresh database (`admin` / `admin` then signs in).

## [0.3.0] - 2026-10-11

### Added

- **Barcode scans work anywhere on the POS.** Scans are recognised page-wide by their timing
  (`useBarcodeScanner`), whatever has the focus: after tapping a product tile (where Enter used to
  re-add _that_ tile), after a dialog closed (where the focus had dropped to nowhere), inside a
  quantity field (the digits are taken out again), during payment (the product is added and the
  total follows) and on the "sale completed" screen (the next sale starts with the scanned
  product). A stray key with nothing focused is routed into the search field. The Products page
  does the same: a scan on the list finds the product, a scan inside the product dialog adds the
  barcode no matter which field was active.
- **"Sale completed" screen.** The moment a sale is saved the POS shows the change due in large
  type, the receipt preview and _Print_ (P) / _Finish_ (Enter, Esc). It moves on to the next sale
  by itself after `pos.auto_finish_seconds` (default 5 s; 0 waits for the cashier); pressing
  _Print_ stops the countdown. The product grid, sales list and cash figures refresh when the
  screen closes, not while it opens, so it appears instantly.
- **Cash-only by default.** `pos.card_payments` (Settings → POS & Printing → _Accept card
  payments_, default off) removes card from every payment choice in the app — POS, session
  billing, refunds, purchases and expenses. The API and schema still accept `card`, so turning it
  on needs no migration.
- **Pairing that explains itself.** Gaming Stations has a _Connect a PC_ dialog: the three steps,
  the main PC's LAN addresses to type into a client (click to copy, from the new
  `GET /system/network`), the Windows Firewall state of the main PC with an _Allow now_ button, and
  the approval list that refreshes every 3 s while the dialog is open. A banner on Gaming Stations
  warns while the firewall rule for port 4700 is missing (`firewall_status`, rule looked up by name;
  the installer adds the rules itself when run as administrator — `windows/hooks.nsh`).
- **Smarter server discovery in the Client.** A discovery reply lists every address of the main PC,
  virtual adapters included; the client now probes `GET /system/health` on the address the reply
  came from first, then on the advertised ones, and pins the first that answers instead of blindly
  taking the first entry (the classic "found the server but never connects"). When a server answers
  discovery but no address accepts connections, the lock screen says so and points at the firewall
  fix. Staff can type an address right on the lock screen (`192.168.1.10` is enough); it is probed
  before saving and the message is specific: no answer, not a LIKApcs server, or a different
  installation than the one the PC is paired with. The health endpoint now reports
  `installationId` and the business `name`.
- **Client settings panel & tray icon.** The client sits in the notification area (status line,
  _Settings…_, _Check for updates_, _Quit_). The panel (Ctrl+Alt+S, or the tray) has Connection
  (status, address, _Forget pairing_), Updates, General (language) and About sections. Connection
  changes and _Quit_ are only possible before pairing or while a staff member has unlocked the PC —
  never under a customer.
- **Client self-update.** Besides the Admin-pushed `update.apply`, the client checks the signed
  release feed 2 minutes after start and every 6 hours and installs by itself while the PC is
  locked with no session (switchable in the panel); otherwise the new version is offered with
  _Install now_. Updates are never installed during a customer session.
- **Kiosk hardening while locked (Windows).** A low-level keyboard hook swallows the Windows keys
  (so Win+D, Win+Tab, Win+R, Win+L…), Alt+Tab, Alt+Esc, Alt+F4, Ctrl+Esc and Ctrl+Shift+Esc; Task
  Manager is disabled through the per-user policy for the duration of the lock and re-enabled on
  unlock, on exit and by the uninstaller; the window takes the foreground back the instant it
  loses it; secondary monitors are covered by black windows. All of it switches off the moment a
  session or a staff unlock starts.
- **Product pictures.** Products can carry a photo — uploaded from a file (scaled to at most 800 px in the
  Admin before upload) or fetched from a link by the server. Pictures show in the product list and on
  the POS tiles; `PUT|DELETE /products/:id/image`, `POST /products/:id/image/from-url` and the public
  `GET /files/products/:name` route (immutable file names, long caching). Files live in
  `<dataDir>/uploads/products` (`LIKAPCS_UPLOAD_DIR`) and are not part of database backups
  (`docs/backups.md`). Migration `0011` adds `products.image_path`.
- **Staff unlock on the gaming PC (Ctrl+Alt+A).** A staff member types their own LIKApcs username and
  password on the locked Client; the server verifies them (`stations.unlock` permission, same lockout
  and rate limits as login) and unlocks the PC for maintenance — no session, no billing. The grant
  ends after `stations.maintenance_minutes` (Settings → Stations, default 15), with the _Lock_ button
  on the widget, with an Admin lock, or when a session starts; the PC re-locks by itself even if the
  server is unreachable. The Admin map shows such PCs as _Maintenance_ (wrench, name, countdown), and
  _Unlock_ in the Admin is now the same time-limited grant. New device-token routes
  `POST /client/staff-unlock` / `/client/staff-lock`; audit `station.maintenance_*`.
- **Client countdown widget.** The always-on-top strip is now a 300 × 96 widget with the station
  code, a large HH:MM:SS, a progress bar for prepaid time, amber/red low-time states, the offline dot,
  staff messages, and the maintenance view with the _Lock_ button. It can be dragged anywhere.
- **Server startup diagnostics.** The embedded server writes `startup.json` (phase, timings, last
  error) next to `server.json`; the Admin start screen shows the live phase, how long it took, and the
  real error text with _Retry_ / _Show log_ actions instead of a generic "starting…" that could
  spin for minutes. A wrong embedded database password is repaired automatically.

### Changed

- **No more surprise printing.** `pos.auto_print_receipt` is off by default and migration 0012
  switches existing installations off too: the print dialog used to pop up after every sale and
  block the cashier for seconds. Turn it back on in Settings → POS & Printing if receipts must
  always print; the countdown then resumes after the print dialog closes.
- **Payment dialog.** The cash field is pre-filled with the exact total (typing replaces it) and
  Enter completes the sale, so an exact cash sale is F6 → Enter. An amount more than €100 000 above
  the total is rejected as a mistyped or mis-scanned code. The cart's quantity field commits on
  Enter / blur (fractional quantities such as 0.5 could not be typed before).
- `pos.scan_increments_quantity` is gone: the cart always merges repeated scans of a product into
  one line; the toggle never did anything (removed by migration 0012).
- **Faster, more robust main-PC start.** The embedded PostgreSQL is recognised as already running
  from its `postmaster.pid` (no `pg_ctl` round trip), a stale pid file after a crash is removed, the
  wait loop fails fast on authentication errors instead of retrying until the timeout (the cause of
  the "starts for a minute, then nothing" reports), and the cluster runs with a lighter
  configuration. The Admin launches the server without blocking and follows its phases live.
- **Password minimum is 4 characters** (short PINs for cashiers). `security.min_password_length` is
  enforced server-side (default 4; existing installations that still had the seeded 8 are moved to 4
  by migration 0011) and can be raised in Settings → Security.
- Dialog inputs no longer lose focus after each keystroke (New employee / product dialogs typed one
  character at a time).
- Admin tiles and lists tolerate external picture links (`img-src http: https:` in the CSP).

### Fixed

- The product dialog's VAT selector showed the literal `{rate}` placeholder instead of the default
  rate.
- Deleting a never-sold product now also removes its picture file.

## [0.2.1] - 2026-10-10

### Changed

- **Release page = two files.** A release now offers exactly `LIKApcs-Setup.exe` (main PC: Admin +
  server) and `LIKApcs-Client-Setup.exe` (gaming PCs), with a download table and SHA-256 checksums in
  the release notes. The versioned duplicates, `.sig` files, server zip and `SHA256SUMS.txt` are no
  longer attached; the server bundle remains a workflow artifact for manual deployments.
- **Update feed moved to the `release-feed` branch.** `latest.json`, `latest-client.json` and
  `SHA256SUMS.txt` are written by the release workflow to
  `https://raw.githubusercontent.com/astlika/LIKApcs/release-feed/` (signatures are embedded in the
  manifests, as before). Admin, Client and the server's Updates page read from there.
  _Installations of 0.1.1 / 0.2.0 still look at the old feed and will not see this or later versions
  by themselves — install 0.2.1 once by hand; from then on updates arrive automatically._

## [0.2.0] - 2026-10-10

First complete release of the ecosystem: one installer for the main PC (Admin + embedded server +
PostgreSQL), one for the gaming PCs, and all business modules of Phases 2–7 — live station map and
session billing, POS with receipts and A4 invoices, products and inventory, purchasing and suppliers,
customers, cash register and expenses, reports, backups/restore, and the updates dashboard with
signed auto-updates. Everything below was verified by the automated test suites (shared 44, server
113, Admin 15, Client 10) and by browser end-to-end runs against a real PostgreSQL database.

### Added

- **Invoices & printing (Phase 7d).** A4 invoices (`F-<year>-NNNNNN`, gap-free) can be issued for
  any completed sale from _Sales › sale › Issue invoice_: buyer picked from the customer list or typed
  in (name, tax/VAT number, address, e-mail), notes and payment term. The document is rendered by the
  Admin app in the operator's language (seller/buyer blocks, lines with VAT, VAT breakdown, payments
  net of change, balance due, bank details and footer from settings) and printed through an isolated
  print document, so the layout never depends on the application stylesheet. Reprints are marked
  _COPY_ and audited (`print_jobs`, `invoice.reprinted`); voiding needs a reason, keeps the number and
  frees the sale for a new invoice (`invoices_one_live_per_sale`). New Admin page _Invoices_
  (`invoices.view`/`invoices.manage`; search, status/period filters, totals, print, void), invoice
  number shown in the sales list, `GET/POST /invoices`, `GET /invoices/:id`,
  `GET /invoices/:id/document`, `POST /invoices/:id/void`, migration `0010_invoices_printing.sql`.
- **Settings › POS & Printing.** Receipt paper width (80/58 mm), _print receipt automatically_
  (the POS now prints the receipt right after a completed sale when enabled), _scanner increments
  quantity_, receipt footer, default invoice payment term, bank details and invoice footer
  (`printing.*` settings).

- **Updates dashboard (Phase 7c).** New Admin page _Updates_ (`updates.manage`): version of the
  main PC (server + Admin + schema), newest release published on GitHub (read from the signed
  update manifests `latest.json` / `latest-client.json`, cached in `application_versions` so the
  page works offline), every approved client PC with its version, online state and
  current / outdated / newer badge, one-click _Update all clients_ (`update.apply` to online
  outdated clients) and the history of update attempts. Clients' `update_status` WebSocket events
  now become `update_history` rows (one per attempt, with the error message); the server records
  its own version change at start-up and the Admin app reports its completed self-update once
  (`POST /system/updates/events`). Optional start-up feed check (`updates.check_on_startup`) and
  `LIKAPCS_UPDATE_FEED_URL` for a local release mirror. Routes: `GET /system/updates`,
  `POST /system/updates/check|push|events`. EN/SQ.
- **Backups & restore (Phase 7b).** Node-native backup engine (works with the embedded Windows
  PostgreSQL that has no `pg_dump`): every table is copied inside one repeatable-read snapshot into a
  `*.likapcs-backup.tar.gz` archive (`manifest.json` + `tables/*.csv`), written to the backup folder
  outside the install directory (`LIKAPCS_BACKUP_DIR`, default `<data dir>/backups`), recorded in
  `backup_history` with SHA-256 and duration. Daily scheduler (`backup.enabled` / `backup.time` in the
  business time zone / `backup.keep_count` retention of scheduled archives). Restore — behind
  `backups.manage`, the administrator's re-typed password and an explicit acknowledgement — takes a
  `pre_restore` safety copy, then truncates and reloads all tables in foreign-key order in one
  transaction, resets sequences, keeps the backup history and the acting session, refuses archives
  of another schema version, notifies Admin apps (`system.restored`) and makes client PCs reconnect.
  Routes `/backups` (list, create, upload, download, delete, restore). Admin: **Backups** page
  (schedule and folder overview, back up now, upload, download, delete, restore dialog with result).
  `docs/backups.md` documents the format, retention, restore and moving to a new PC.
- **Suppliers & purchases (Phase 7a).** Server: `PurchasingService` — suppliers (unique names,
  deactivate instead of delete, purchase totals and open balance per supplier) and purchases with
  references `B-<year>-NNNNNN`: lines in milli-quantities with unit cost and VAT, additional costs,
  immediate or later (partial) receiving that books `purchase_receipt` inventory movements and keeps
  `products.purchase_cost_cents` (last) and `average_cost_cents` (weighted average) current, supplier
  payments by any method where cash leaves the open drawer as a `supplier_payment` movement, and
  cancellation only for untouched orders. Routes under `/suppliers` and `/purchases` guarded by
  `purchases.view` / `suppliers.manage` / `purchases.manage` / `purchases.pay`; audit entries for
  every write. Admin: **Suppliers** page (search, contacts, balances, edit / deactivate) and
  **Purchases** page (filters with period summary, new-purchase form built from a scanner-friendly
  product picker with live subtotal / VAT / total, receive-now and pay-now options, detail dialog to
  receive outstanding lines, record payments through the shift guard and cancel). Navigation,
  command palette and EN/SQ dictionaries extended; integration tests for weighted average cost,
  partial receipts, drawer payments and permissions.
- **Cash register, expenses, customers & reports (Phase 6).** Server: `CashService` (registers,
  one open shift per register, opening float, pay-in / pay-out with an insufficient-cash guard, close
  with counted amount → expected / difference frozen on the shift, drawer ledger written only inside
  the transactions that move money: net cash of sales and cash-paid sessions, cash refunds, drawer
  expenses and their voids), `ExpensesService` (seeded categories EN/SQ, expenses by date / category /
  payment method, _paid from the drawer_ needs an open shift, void with reason), `CustomersService`
  (generated codes `C-000001`, search by name / phone / code, membership, default discount,
  blocked / archived status, detail with lifetime stats and recent receipts / sessions) and
  `ReportsService` (sales, refunds, VAT, by day / hour / payment method / source / category / product /
  station / employee, gaming minutes, expenses and closed shifts for any date range; CSV export of
  sales, receipt lines, expenses, sessions and shifts — UTF-8 BOM, `;` separator). Report days and
  CSV timestamps follow the business time zone (`locale.timezone`), not UTC. New setting
  `cash.require_open_shift` (default on): a cash sale or cash-paid prepaid session without an open
  shift is refused with `409 SHIFT_REQUIRED`; `cash.difference_warning_cents` highlights large
  closing differences. Migration `0009` seeds the main register and lookup indexes. Admin: _Finance_
  section with **Cash Register** (live drawer summary, pay-in / pay-out, ledger, close-shift dialog
  with difference preview, printable shift report, shift history), **Expenses**, **Customers** and
  **Reports** (quick ranges, stat tiles, bar charts, tables, CSV download); top-bar shift pill; a
  shift guard that opens the _Open shift_ dialog on `SHIFT_REQUIRED` and retries the original
  action; command-palette entries. All translated EN/SQ. 12 new server integration tests cover the
  whole money trail of a shift against the ledger and the report.
- **Customer on sales and sessions.** Type-ahead customer picker in the POS cart and in both session
  start dialogs (free text still allowed for walk-ins). A customer's default discount
  (`customers.discount_bp`) is applied **by the server** to retail sales when the cashier enters no
  explicit sale discount — no `pos.discount` permission needed, never stacked with a manual
  discount, shown as _Member discount_ in the cart and on the receipt; blocked or archived customers
  are refused (`409 CUSTOMER_NOT_ACTIVE`). Resuming a parked sale restores the linked customer.
  Shared `customerDiscountCents()` is the single implementation used by the POS preview and the
  server (unit-tested).
- Drawer ledger rows carry the receipt / refund number as their reason, so the shift report reads
  like a bank statement.
- **PanCafe-style station map.** _Gaming Stations_ is now a floor map of PC icons (number on the
  screen, colour = state: free, in use, expiring soon, paused, locked, offline/disabled) with the live
  timer, cost and a prepaid progress bar under each icon. One click selects a PC and enables a fixed
  action bar (Start / Stop, Pause / Resume, Add time, Lock / Unlock screen, Message, Restart,
  Shut down, Details); double-click or **Enter** runs the main action; right-click opens a context
  menu with every action; arrow keys move the selection; **Esc** deselects. Quick start dialog with
  _Open time_ (postpaid), prepaid packages, quick durations and custom minutes, cash/card tender and
  optional customer. Zone filter and grouping, icon-size slider (persisted), legend counts. Keyboard
  and mouse flows are covered by a Playwright script against a real client PC
  (message shown on the PC, unlock on start, lock on stop). Fully translated EN/SQ.
- **Login: "Stay signed in on this PC".** Checked → the server issues a 30-day session
  (`LIKAPCS_REMEMBER_DAYS`, default 30) kept in persistent storage; unchecked → a shift-length
  session (`LIKAPCS_SESSION_HOURS`, default 12) that is forgotten when the app is closed. Shared
  `loginRequestSchema.rememberMe`; integration test for both lifetimes.
- **Main PC server controls.** When the bundled server is not running, the login page shows a
  prominent _Start server_ button (instead of a bare connection error). _Settings → Server on this
  PC_ gains Start / Stop (with confirmation) next to Restart, and a live tail of the server log
  (`embedded_server_log` Tauri command — reads only the server's own log file).

### Fixed

- Station map: a focused PC tile and the page-level keyboard handler no longer both react to
  **Enter**; double-click on a not-yet-selected PC runs the action for that PC (the previous
  implementation read a stale selection).

- **Point of sale, catalogue & inventory (Phase 5).** Server: `CatalogService` (tax categories,
  categories, products with multiple/pack barcodes, generated SKUs, opening stock, archive-instead-of-
  delete for products with history) and `SalesService` (cart pricing from the database only, line and
  sale discounts with largest-remainder tax allocation, tax-inclusive/exclusive prices, cash change,
  mixed tenders, parked sales, completion, void, partial/full refunds with restock, receipt data,
  audited reprints). Stock is reserved in the same transaction as the sale with row locks;
  `409 INSUFFICIENT_STOCK` is atomic. Shared `@likapcs/shared/sale-math` is the integer-cents formula
  used by server and Admin.
- API: `/api/v1/catalog/{tax-categories,categories}`, `/api/v1/products` (+ `/lookup?code=`,
  `/:id/barcodes`, `/:id/stock`), `/api/v1/inventory/movements`, `/api/v1/sales` (+ `/suspend`,
  `/:id/complete`, `/:id/void`, `/:id/refund`, `/:id/receipt`).
- Admin: _Point of Sale_ (scanner/keyboard-wedge detection, category chips and product tiles, cart
  with quantities and permission-gated discounts, F2/F4/F6/F8/Esc shortcuts, cash quick-tender with
  change, card and split payments, park/resume, on-screen receipt and 58/80 mm print layout),
  _Products_ (search, category and low-stock filters, product editor with barcodes and opening stock,
  stock adjustments and counts, movement ledger, categories), _Sales_ (filters, totals, sale detail,
  refund dialog, receipt reprint, resume parked sales). Fully translated EN/SQ.
- Tests: 10 sale-math unit tests, 9 POS integration tests (catalogue, lookup, totals/tax, idempotency,
  permissions, over/under-payment rules, atomic stock, discounts and mixed tenders, park/complete/void,
  refunds, stock counts and ledger, receipts/reprint, archive vs delete), 5 Admin cart tests.

- **Gaming sessions & billing (Phase 3).** Server: `PricingService` (rules + prepaid packages,
  station/weekday/time-window resolution, happy hours, validity dates) and `SessionsService`
  (quote, start, pause, resume, extend, end, cancel, server-side expiry with warnings, grace pause
  for offline PCs, idempotent starts via `clientRequestId`, event timeline with PC acknowledgements).
  Prepaid sessions are paid at start, postpaid sessions are billed **exactly once** at the end; every
  bill is a `sales` row with `sale_items`/`payments` and a `R-<year>-NNNNNN` receipt number from
  `document_sequences`. Pricing terms are frozen per session (`0008_session_billing_terms.sql`).
  Shared `@likapcs/shared/billing` implements the integer-cents formula used by server and Admin.
- API: `GET/POST/PATCH/DELETE /api/v1/pricing/{rules,packages}`, `GET /pricing/packages?stationId`,
  `POST /sessions/quote`, `POST /sessions`, `POST /sessions/:id/{pause,resume,extend,end,cancel}`,
  `GET /sessions`, `GET /sessions/:id`, `GET /sessions/:id/events`. Station summaries now carry the
  live session (`occupied` / `paused` statuses, countdown, current amount); `server.welcome` sends
  the live session to a reconnecting PC; `client.event session_expired_locally` is reconciled.
- Admin: _Pricing_ page (rules and packages CRUD, EN/SQ) and session controls in the station dialog
  (prepaid with packages or custom minutes and a live quote, postpaid, pause/resume, extend, end with
  payment method and permission-gated discount, cancel), live timers and amounts on the station grid.
- Tests: 11 billing unit tests, 7 session integration tests (prepaid/extension/expiry, postpaid
  exactly-once, cancel rules, grace pause, history, permissions), API-driven session test against the
  real client agent, Admin timer projection tests.

- **LIKApcs-Client** (`apps/likapcs-client`): the gaming-PC agent. Lock screen with station code and
  welcome message, prepaid session countdown overlay, automatic server discovery and pairing (server
  pinned by installation id), one-time device approval flow, authenticated WebSocket with heartbeats,
  replay-/expiry-safe command execution with exactly-once acknowledgements, local expiry lock,
  Windows kiosk window with focus guard, Credential-Manager secret storage, autostart, single
  instance, signed auto-update from `latest-client.json`, EN/SQ, technician panel (`Ctrl+Alt+S`).
- Server: `POST /api/v1/stations/:id/command` (lock, unlock, message.show, power.restart,
  power.shutdown, update.apply — permission-checked, acknowledged, audited) and
  `POST /api/v1/devices/update-outdated`; automatic `update.apply` push to outdated clients
  according to the `updates.client_policy` / `updates.maintenance_window` settings.
- Admin: station dialog buttons _Lock / Unlock / Show message / Restart PC / Shut down PC / Update
  client_ and an _Update clients_ action on the Stations page.
- Release pipeline builds and signs `LIKApcs-Client-Setup.exe` and publishes `latest-client.json`;
  `pnpm release:bump` and the version check cover the client package.
- Integration test driving the real client agent against the real server
  (`client-agent.test.ts`).

### Changed

- An approved device may re-register (reinstall) only until its token has been collected; after
  that staff must re-issue the token in the Admin app.

**Main-PC installer (embedded server).** One installer for the main PC: `LIKApcs-Setup.exe` now
contains the Admin app **and** the LIKApcs Server with its own PostgreSQL. No Node.js, PostgreSQL,
`.env` or command line is needed any more.

### Added (installer & embedded server)
- **Server, embedded mode** — with no `LIKAPCS_DATABASE_URL` the server initialises and runs a
  private PostgreSQL cluster in the per-user data directory (`%LOCALAPPDATA%\LIKApcs-Data`),
  generates its credentials once (`config.json`, mode 0600), applies migrations and listens; all
  without prompts (`src/embedded/*`). Loopback-only `POST /system/control/stop` (token protected)
  for graceful shutdown; `server.json` state file; file logging with size rotation.
- **Server CLI**: `start` (detached background process), `stop`, `status`, `discover`, `data-dir`.
- **LAN discovery**: UDP responder on port 4701 (`LIKAPCS_DISCOVER_V1`), used by secondary Admin PCs
  (login screen → _Find server on the network_, automatic when exactly one server answers) and by the
  upcoming client.
- **Admin desktop shell**: supervises the bundled server ("Starting LIKApcs server…" gate on launch),
  tray icon (Open / Restart server / Close / Stop server and close), close-to-tray, single instance,
  start-at-login with `--background`, `Settings → System → Server on this PC` (status, version,
  data folder, log file, _Restart server_, _Allow through Windows Firewall_, autostart switch).
- `scripts/stage-runtime.ps1`: stages Node.js 22 + portable PostgreSQL 17 (SHA-256 verified
  downloads, trimmed to what `initdb`/`pg_ctl`/`postgres` need) + the bundled server into
  `src-tauri/runtime/`; NSIS hooks stop the server before and start it after every install/update.
- Tests: embedded PostgreSQL lifecycle (initdb → start → auth → stop) and discovery round-trip.

### Changed (installer & embedded server)
- Server bundle is fully self-contained (`tsup` `noExternal`), version embedded at build time.
- Admin updater copy: one update installs Admin + server together on the main PC.
- CI: GitHub Actions bumped to current majors (checkout v7, setup-node v6, upload-artifact v6,
  download-artifact v7, pnpm/action-setup v6) — removes the Node 20 runner deprecation warnings.

## [0.1.1] - 2026-10-09

First update delivered through the in-app updater.

### Security
- Dependency updates closing all open Dependabot alerts: `react-router-dom` 6 → 7.18 (open-redirect
  and SSR hydration advisories), `vite` 5 → 6.4, `vitest` 2 → 4.1 (+ `tinypool`, `esbuild`).
  Navigation, setup wizard, settings deep links and command palette re-verified end-to-end.

### Added
- `.github/dependabot.yml`: weekly grouped dependency PRs (npm, Cargo, GitHub Actions).

### Changed
- README: CI/Release badges and direct download links; docs record the verified `v0.1.0` release.

## [0.1.0] - 2026-10-09

First public release: Phase 1 foundation plus the release/update pipeline.

### Added — Release & updates
- Public GitHub repository with CI (`ci.yml`) and a release pipeline (`release.yml`) that builds the
  signed Windows installer (`LIKApcs-Setup.exe`), the server bundle (`likapcs-server-<version>.zip`),
  `latest.json` and `SHA256SUMS.txt`, and publishes them as a GitHub release.
- **In-app updates for the Admin application**: Settings → About → *Check for updates* →
  *Download and install* (progress, release notes, restart). Updates come from GitHub Releases and are
  verified with the LIKApcs minisign key before installation; an "Update available" badge appears in
  the topbar after the automatic start-up check. Browser builds link to GitHub Releases instead.
- Desktop build defaults the server address to `http://127.0.0.1:4700`; the login screen opens the
  server-address panel automatically when the server cannot be reached.
- Server deployment helpers: `deploy/README.md` and `deploy/install-windows.ps1` (WinSW service +
  firewall rule).
- Scripts: `pnpm release:bump <version>` (sets the version everywhere the release checks) and
  `pnpm secret:scan` (blocks keys/tokens/real `.env` files from being committed).
- Application icon set (`src-tauri/icons`, incl. `icon.ico`).

### Phase 1 — Foundation

#### Added
- Monorepo (pnpm workspaces): `apps/likapcs-server`, `apps/likapcs-admin`, `apps/likapcs-client` (placeholder), `packages/shared`, `database/migrations`, `docs`, `scripts`, `.github/workflows`.
- **Shared library** `@likapcs/shared`: integer-cents money arithmetic with explicit rounding, DD.MM.YYYY / 24h formatting, 36 permissions and 6 system roles, typed settings schema with defaults, zod request schemas and response DTOs, WebSocket protocol v1, SemVer compatibility rules. Unit tests for money, formatting, versions and settings.
- **Database**: migrations `0001_core` … `0007_gaming` creating all 33 required tables (plus supporting tables) with CHECK constraints, partial unique indexes (one approved device per station, one live session per station, one open shift per register), `updated_at` triggers and seeded roles/permissions/settings. Checksummed, transactional, advisory-locked migration runner.
- **Server** (Node 20 / Fastify 5 / PostgreSQL): configuration from environment only; scrypt password hashing; hashed bearer sessions with expiry and lockout after failed logins; permission-checked HTTP API v1 (system/setup, auth, users, roles, settings, stations, devices, audit, dashboard); audit logging; realtime hub with `/ws/admin` (events) and `/ws/client` (hello/heartbeat/sequenced commands with exactly-once acks); device registration with admin approval and one-time token hand-out; heartbeat sweep and connection logs; `cli.js migrate | migrate:status | create-admin`. 48 integration tests + unit tests.
- **Admin** (React 18 / Vite 5 / Tauri 2 scaffold): design system with dark and light themes; English/Albanian with instant switching and a parity test; setup wizard; login with configurable server address; dashboard with real database aggregates; stations grid with live status, add/edit/disable/delete, pending-device approval, revoke/re-issue token, connection log; employees with role matrix, create/edit/deactivate/reset password; settings with dirty tracking and validation; audit log with filters; command palette (Ctrl+K); forced password change; session-expiry handling.
- **CI**: `ci.yml` (lint, typecheck, format check, migration validation against PostgreSQL 17, all tests, server + admin web builds, manual Windows native build) and `release.yml` (tag/version/changelog verification, server bundle, Windows NSIS installer with optional code signing, checksums, draft release).
- **Docs**: architecture (incl. financial definitions), database schema, network protocol, development setup, GitHub setup.

#### Not yet implemented (explicitly)
- POS, inventory, purchases, customers, cash register, expenses, reports, printing (Phase 2 & 5).
- Gaming sessions, pricing, billing and session commands (Phase 3) — schema and protocol are ready.
- LIKApcs-Client application (Phase 4).
- Backups/restore (Phase 6) and signed auto-updates / update dashboard (Phase 7).
- Server and (future) Client updates are not yet orchestrated from the Admin app (Phase 7); the
  server is updated by unzipping the new bundle and running `npm run migrate`.
