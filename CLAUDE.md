# CLAUDE.md: Altaventures Client Hub

**Artifact type:** Build specification for Claude Code
**Functional source:** `CLAUDEclienthubcrm.md` (v2.1) is authoritative for scope, stage machine, security rules, and copy. This file documents the concrete implementation decisions made while building it — where they add detail, this file and the source spec should agree; if a future edit makes them diverge, treat the source spec as the intent and this file as the as-built record.
**Domain:** `account.altasme.com`
**Sibling app:** `clientkeeper` (`clientkeeper.altasme.com`) — the internal CRM. Separate repo, separate Cloudflare Pages deployment, **same D1 database**. See "Shared D1 database" below.
**Related:** the marketing site (`altasme/altaventureswebsite`) hosts `/foryourbusiness`, whose ₱299 ganap.net checkout is the entry trigger for this app (see "Where this sits in the ecosystem" below).

---

## 0. Where this sits in the ecosystem

- Separate application from the static marketing sites (`altasme.com`, `/foryourbusiness`, `/limitedoffer`). Those stay static and chat-first. This is a full app (D1, auth, server endpoints).
- Entry trigger: the ₱299 checkout on `/foryourbusiness` is paid via ganap.net. On confirmed payment, **this app's own webhook** (not the marketing site's) creates the client + project records and sends a payment-confirmation email (see §1 item 11 — it no longer issues a WorkOS invitation). This app owns everything from `payment_received` onward.
- **The marketing site's existing `/testpayment` + `orders`/`customers` D1 tables become legacy once this ships.** Today ganap.net's webhook for the `/foryourbusiness` project points at `https://altasme.com/testpayment` (in the marketing site repo). Once this app's own webhook handler (`functions/api/webhooks/ganap.ts`) is live and deployed, **repoint ganap.net's webhook URL** (same dashboard field already used twice for that project) to this app instead, so this app's `clients`/`projects`/`payments` tables become the one live source of truth. The marketing site's old tables and functions are deliberately left in place afterward (historical paid-order data shouldn't vanish) but stop being the active path — noted here so it isn't mistaken for an oversight later.
- Formalized flow: Payment (ganap.net) → account-creation email → account created → discovery call first → build → presentation → commercial unlock → ₱1,499 → Essential. Client stages are controlled in ClientKeeper.

---

## 1. Locked decisions (beyond the source spec)

1. **Two separate GitHub repos, two Cloudflare Pages projects, one shared D1 database.** Not a monorepo. A bug in this app's client-facing code has no code path into ClientKeeper's admin endpoints — the isolation is structural (separate deployments, separate Functions), not just a convention.
2. **This app owns every public-facing endpoint.** The ganap.net payment webhook, the WorkOS invitation-acceptance callback, and all client-scoped read/write endpoints live here. **ClientKeeper has zero public endpoints** — everything there requires a staff WorkOS session. This is the strongest version of the source spec's isolation goal (§1.1).
3. **Staff roles live in a D1 `users` table, not WorkOS Organizations/roles.** Researched WorkOS's real invitation/roles API against `workos/workos-node`'s source on GitHub (`workos.com` is blocked by this sandbox's proxy, same restriction hit building the marketing site's WorkOS integration): WorkOS *can* attach a `role_slug` to a user, but only via an Organization Membership — there is no role concept for a user outside an Organization. Standing up a WorkOS Organization purely to hang four role slugs (Owner/Developer/Admin/Sales) off it is unnecessary complexity for V1, which has no self-service "invite a staff member with a role" UI anyway. Roles are assigned by a one-time manual D1 insert per hire. This is exactly the fallback the source spec itself allows (§10: "if roles are not fully managed in WorkOS"). WorkOS is used purely to authenticate *who* is making a request; authorization (*what they can do*) is a local D1 lookup.
4. **All invitations (staff and client) are plain `POST /user_management/invitations` with just `email`** (no `organization_id`, no `role_slug`) — confirmed via the same SDK-source research: WorkOS sends the invitation email itself and also returns `accept_invitation_url` if a different delivery path is ever wanted. `expires_in_days` is available if a shorter/longer expiry than WorkOS's default is wanted later.
5. **Account-creation bridge uses two redundant signals**, mirroring the ganap.net webhook-vs-browser-redirect pattern already proven on the marketing site: the primary path is the OAuth `code` exchange at `/api/auth-callback` when the browser completes AuthKit signup and redirects back; the `invitation.accepted` webhook (confirmed as a real WorkOS event via the same SDK research) is a secondary, idempotent backstop that catches acceptance even if the browser redirect never lands (closed tab, network drop, etc.). Both signals match the WorkOS user to its `clients` row by email **case-insensitively** (`LOWER(email) = LOWER(?)`) — caught live in testing: WorkOS normalizes emails to lowercase on signup, while the email stored from ganap.net's payload is only trimmed, not lowercased (whatever capitalization the customer typed at checkout), so an exact-match comparison intermittently failed for the very same address.
6. **Booking system: RESOLVED [2026-09-07], real engine built — see §10.** This originally shipped as interim behavior (client submits preferred times, staff calls manually) per the source spec's own default (§11 open item #2), pending a real spec. That spec arrived; §10 documents the real booking engine that replaced it. Kept here for history: the interim behavior no longer exists in the codebase.
7. **Resource/ebook library deferred to V1.1**, per the source spec's own flag that it's the most deferrable V1 item — confirmed with the user. No `resources`/`resource_access` tables in the V1 schema; add them when this is scheduled.
8. **Chat handoff reuses the marketing site's pattern, not its code** (separate repo — no cross-repo import). `src/lib/contact.ts` here has its own `wa.me`/`viber://`/`m.me` URL builders, seeded from the same numbers as `altaventureswebsite`'s `CONTACT` constant. Keep both in sync by hand if the numbers ever change.
9. **One WorkOS login, one business — confirmed with the user.** A `clients` row is 1:1 with a `workos_user_id` (enforced by a `UNIQUE` constraint), and that's a deliberate choice, not just a schema default: if the same person pays for a second, separately-emailed order, that becomes a fully separate account, not a second business folded into their existing one. This surfaced as a real bug during testing: a client already logged into WorkOS from an earlier order clicked "Create Your Account" for a *second*, differently-emailed paid order, and WorkOS silently reused the existing browser session instead of prompting a real login — the person was invisibly logged into their *first* account, with the second paid order left sitting unlinked with no indication anything was wrong. Fixed in `functions/api/auth-start.ts` by adding `prompt=login` to the authorize URL, which forces WorkOS to always show a real login/signup screen rather than silently reusing an active session (confirmed as a genuine passthrough param via `workos-node`'s own source/tests, `workos.com` being proxy-blocked here as usual). Every account-creation attempt is now a conscious choice of which email to sign in with.
10. **`screen_hint` fix [2026-09-06]: a first-time client was landing on the sign-in screen instead of sign-up.** `/api/auth-start` never set WorkOS's `screen_hint` param, and per `workos-node`'s own SDK (its `authkit-nextjs` package's `getScreenHint()` explicitly falls back to `'sign-in'` unless told `'sign-up'`), that means AuthKit's hosted UI defaulted to sign-in for every caller — including a client's very first visit right after paying, via the marketing site's "Create Your Account" link, who has no account yet. Fixed by reading an optional `?intent=signup` query param on `/api/auth-start` and only then adding `screen_hint=sign-up` to the authorize URL; the marketing site's `ForYourBusinessThankYouPage.tsx` now links to `/api/auth-start?intent=signup`. This file's other two callers — `src/lib/MeContext.tsx`'s two "unauthenticated, bounce to login" redirects, for a session-expired *returning* client — deliberately omit `?intent`, so they keep getting the (correct, default) sign-in screen. `screen_hint` is a genuine passthrough param on the `authorize` endpoint, confirmed against `workos-node`'s own interface types and test suite (`workos.com` itself proxy-blocked here, as usual).
11. **"One way in" fix [2026-09-07]: the ganap webhook no longer sends a WorkOS invitation at all.** Item 4 above (`POST /user_management/invitations`) meant WorkOS emailed its own `accept_invitation_url` automatically the instant a payment cleared — at the same moment the marketing site's thank-you page showed its own "Create Your Account" button (item 10's `?intent=signup` link). A real client hit both at once and got confused about which was the actual way to sign up, since either one worked and completed the exact same account. Per the operator's explicit instruction, there must be exactly one entry point: the thank-you page's button. `functions/api/webhooks/ganap.ts` no longer calls WorkOS's invitations API in any form — `functions/_lib/workos.ts`'s `sendInvitation()`/`WorkosInvitation` were deleted outright as a result (zero remaining callers in this repo). In its place, the webhook sends a plain **payment-confirmation email** (`functions/_lib/email.ts`, via Resend, best-effort) whose only account-creation mention is a small footer notice linking to the same `?intent=signup` URL — never the headline of the email, and omitted entirely for a returning client who already has a linked account (they get a dashboard link instead). This required no change to the actual linking logic (`functions/_lib/accountBridge.ts`): it already matched a WorkOS user to a `clients` row purely by email against an unlinked, paid row, with no dependency on an invitation token ever having existed — so self-serve signup via `/api/auth-start?intent=signup` links correctly with no invitation in the picture at all. The `invitation.accepted` webhook (`functions/api/webhooks/workos.ts`) is left in place as a harmless, now-dormant backstop — it only ever fires for a WorkOS invitation, and none get created through this app's own flow anymore, but it costs nothing to keep for the rare case of a staff member manually inviting someone from the WorkOS dashboard directly. `clientkeeper`'s "Resend Account Invitation" action (`functions/api/app/clients/[id]/resend-invite.ts`) was changed the same way — it now re-sends the same reminder email instead of a second WorkOS invitation; see that repo's CLAUDE.md.

---

## 2. Tech stack

Matches the marketing site's proven stack, so patterns and conventions transfer directly:

- **Frontend:** React 18 + Vite + TypeScript + Tailwind CSS.
- **Server:** Cloudflare Pages Functions (`functions/`) — the only layer bound to D1.
- **Database:** Cloudflare D1 (SQLite), shared with `clientkeeper`.
- **File storage:** Cloudflare R2 — deferred until the resource library (V1.1).
- **Auth:** WorkOS AuthKit, called via plain `fetch()` against the REST API (no Node SDK — Cloudflare Workers isn't a Node runtime), same approach as the marketing site's `functions/api/auth-callback.ts`.
- **Email:** WorkOS sends whatever auth emails its own hosted signup/login flow triggers (magic auth, password reset) — it no longer sends a client-facing invitation email at all (see §1 item 11). Resend sends every app/funnel email (payment confirmed, discovery reminder, etc.), including the one account-creation nudge that exists.
- **Hosting:** Cloudflare Pages, custom domain `account.altasme.com`.

No `pdf-lib`/`qrcode` here — those are marketing-site-specific (WSA-free PDF generation, `/foryourbusiness` QR payment rendering) and don't apply to this app.

---

## 3. Shared D1 database

`d1/schema.sql` in **this repo** is the canonical schema — `clientkeeper` reads/writes the same physical database, it does not get its own copy of this file. Apply it once:

```
npx wrangler d1 execute <database-name> --remote --file=./d1/schema.sql
```

(or paste into the D1 Console tab in the Cloudflare dashboard — if it rejects a multi-statement paste, split into smaller chunks, the same issue hit with the marketing site's simpler `orders`/`customers` schema).

**Both** Cloudflare Pages projects (`clienthub` and `clientkeeper`) must bind the *same* database id under variable name `DB` (Settings → Functions → D1 database bindings in each project). Every Function reads it as `env.DB`.

Tables (see `d1/schema.sql` for full definitions and comments): `users` (staff, role lives here), `leads`, `clients`, `businesses`, `project_stages` (static reference data, seeded in the schema file itself), `projects`, `stage_history`, `discovery_sessions`, `presentations`, `offers`, `offer_events`, `payments`, `subscriptions`, `client_activity`, `notifications`, `audit_log`.

No RLS — enforcement is entirely in the Functions layer of each app, per the source spec §6.

---

## 4. Stage machine

States: `payment_received, account_created, discovery, building, ready_for_presentation, presentation, post_presentation, offer_unlocked, conversion, essential_upsell`, plus `on_hold, cancelled, completed` reachable from any active state.

Allowed forward transitions: strictly the sequence above, one step at a time. The only way to break sequence is an admin override (a ClientKeeper-only action) that requires a reason and writes both `audit_log` and `stage_history`. Every transition — forward or override — writes `stage_history` with `actor_id` and (for overrides) `reason`.

The transition map is validated in application code (a shared TypeScript module, not recomputed from `project_stages` — that table is reference/display data only). Both this app and `clientkeeper` need the same map; until there's a real reason to share code across the two repos (there isn't yet — the two apps' server layers are deliberately independent per §1.2 above), keep the map duplicated in each repo's own stage-machine module rather than reaching for a shared package. Revisit only if the two copies actually drift.

---

## 5. Security (client-facing endpoints)

Every endpoint here must, per the source spec §6:

1. **Authenticate** the WorkOS AuthKit session.
2. **Authorize ownership** — the requested resource belongs to *this* authenticated client. Never trust an id from the request without checking it against the session.
3. **Stage-gate** — return commercial/offer data only when the client's stage has reached it. A locked offer returns nothing, not a hidden-in-the-UI value.

No endpoint here can change `stage`, `current_offer`, `current_plan`, or any other commercial column — those mutations exist only in `clientkeeper`. Profile edits (name, mobile, facebook, current_website) go through one dedicated endpoint that touches only those fields.

### 5.1 Session handling — a home-rolled cookie, deliberately not WorkOS's native session

Researched WorkOS's real session model against `workos-node`'s actual source (`workos.com` is proxy-blocked here): `access_token` is a short-lived JWT verified via `https://api.workos.com/sso/jwks/<client_id>`, refreshed via `POST /user_management/authenticate` with `grant_type=refresh_token`. WorkOS's own SDK wraps this in a "sealed session" cookie helper (`CookieSession`) built on `jose` + `iron-webcrypto` — both genuinely Web-Crypto-native, so technically usable in a Worker.

**Deliberately not used.** Pulling in `workos-node` for its session primitive risks dragging in its full HTTP client (used nowhere else in this app — everything else is plain `fetch()`, see `functions/_lib/workos.ts`) and Node-specific bundling issues beyond just that one piece. For a V1 client portal (not a banking app), `functions/_lib/session.ts` implements a simple HMAC-signed cookie instead, reusing the same `hmacSha256Hex`/`timingSafeEqual` primitives already proven for ganap.net/WorkOS webhook verification (`functions/_lib/crypto.ts`). Payload is minimal: `clientId`, `workosUserId`, `issuedAt` — a 30-day max age, `HttpOnly; Secure; SameSite=Lax`. **The real tradeoff, stated plainly:** if a client's WorkOS account is later suspended/revoked, this session keeps working until it naturally expires, rather than being invalidated immediately the way a WorkOS-native session would be. Acceptable for V1; revisit if that gap ever actually matters.

`/api/auth-callback` issues the cookie on successful account link (or re-link on a returning login). `/api/auth-logout` clears it. `functions/api/client/_middleware.ts` validates it on every route under `/api/client/*` (Cloudflare Pages Functions scopes a `_middleware.ts` to its own directory tree — `/api/auth-*` and `/api/webhooks/*` are untouched by it) and attaches `clientId`/`workosUserId` onto the request `data` object; every downstream client endpoint scopes its queries to that `clientId`, never to an id taken from the request itself.

**Failed-login state is surfaced, not silently retried.** `auth-callback.ts` redirects to `/?error=no_account` (no `clients` row matches the signed-in email — see guardrail below) or `/?error=auth_failed` (the code exchange or account link itself failed) rather than just bouncing back to the dashboard. `src/lib/MeContext.tsx` checks for `?error=` before doing anything else and, if present, renders a dedicated screen (headline + explanation + Try Again + Message Us) instead of its normal "unauthenticated → redirect to `/api/auth-start`" behavior. This was a real bug caught live: without this check, an error redirect immediately triggered another unauthenticated `/api/client/me` call, which redirected straight back into `/api/auth-start` — a silent, rapid infinite loop with no explanation ever shown to the customer.

**`no_account`'s "Try Again" sends the client back to sign-up, not sign-in [2026-09-07 fix].** Both error screens shared one `handleRetry` that always redirected to bare `/api/auth-start` (sign-in). For `no_account` specifically — "We couldn't find a matching order," meaning they completed a real WorkOS sign-in/signup but the email didn't match any paid `clients` row — sending them to a sign-in retry assumes they already have the right account when the actual problem is almost always that they entered the wrong email during account creation. `handleRetry` now branches on `code`: `no_account` → `/api/auth-start?intent=signup` (same signup entry point as everything else in the "one way in" fix above), `auth_failed` → unchanged plain `/api/auth-start`, since that's a generic exchange/session failure unrelated to email matching. Verified via Playwright against the built `dist/` (`vite preview`): clicking "Try Again" on `/?error=no_account` navigates to `/api/auth-start?intent=signup`; on `/?error=auth_failed` it navigates to plain `/api/auth-start`.

---

## 6. V1 scope — implemented

Per the source spec §39/§40, one primary action per stage. All of the below is built and locally verified (see §7's testing note):

- **`GET /api/client/me`**: the one read endpoint the dashboard needs — profile, most recent project's stage, and whatever discovery/presentation/offer data is relevant. Internal fields (`discovery_sessions.internal_notes`, a locked offer's `content`) are never selected in the query at all, not filtered out after the fact.
- **`POST /api/client/schedule`**: "Schedule a Call" / "Schedule Presentation" — the interim booking behavior (§1.6), upserting the one `discovery_sessions`/`presentations` row per project with the client's preferred times.
- **`POST /api/client/profile`**: the one profile-edit endpoint per §5 above. Email is deliberately not editable in V1 — it's the field the account bridge matches on, and there's no re-verification flow yet to safely let a client change it themselves.
- **`src/pages/DashboardPage.tsx`**: renders one primary action per stage exactly per the list below. `src/components/ProgressRail.tsx` shows Payment/Account/Discovery/Build/Presentation done-or-active, and collapses every commercial stage (`post_presentation`, `offer_unlocked`, `conversion`, `essential_upsell`) into a single generic "Next Steps" pill — verified by screenshot that no commercial stage name ever renders there.
  - **Discovery (default post-account):** "Talk to Your Developer" — Schedule a Call + Chat with Your Developer (`src/components/ChatModal.tsx`, opens Messenger/Viber/WhatsApp via `src/lib/contact.ts`).
  - **Building:** status only, no action.
  - **Ready for Presentation:** Schedule Presentation.
  - **Presentation:** status only + chat fallback.
  - **Post-presentation onward:** renders the client's unlocked `offers` row generically (`headline`/`price`/`body` from its JSON `content`) if one exists, a generic "we'll be in touch" message if not (no offer exists to unlock yet until `clientkeeper`'s unlock action is built).
  - **on_hold / completed:** simple status states.
- **`src/pages/WebsitePage.tsx`**: adapts by stage (Discovery / In Development / Ready / Live with a visit link using `project.website_url`), exists from day 1 per the spec.
- **`src/pages/AccountPage.tsx`**: name, business, email (read-only), mobile, Facebook, current website, created date. No internal CRM fields.
- **Resources:** deferred to V1.1 (see §1.7 above) — not built.

---

## 7. Definition of done (V1)

- [x] ganap.net webhook creates client + project + payment and sends a payment-confirmation email with an account-signup link (idempotent on `external_reference`, signature-verified). It no longer issues a WorkOS invitation — see §1 item 11.
- [x] Client rows exist at payment; the WorkOS user links on self-serve signup via `/api/auth-callback` (or, for the rare manually-invited case, the `invitation.accepted` webhook backstop). "Paid, no account" list + re-issue action live in `clientkeeper` (`resend-invite.ts`, now email-based per §1 item 11); the underlying data (`clients.invitation_status`) drives both.
- [x] A WorkOS user is only ever linked to a client with a matching paid order — never provision access from a WorkOS sign-in with no paid order behind it (verified: an `invitation.accepted` event, or a plain self-serve signup, for an email with no paid order creates no client link — `linkClientAccount` matches by email against an unlinked `clients` row regardless of how the WorkOS user got there).
- [x] Verified locally (see below) for this app's own endpoints: locked offer returns nothing; no client endpoint can mutate stage/offer/plan (structurally true — no such endpoint exists); D1 unreachable except through Functions; unauthenticated requests rejected (401 on every `/api/client/*` route with no/invalid session cookie). Cross-client id guessing is moot by construction — no client endpoint accepts a client/project id from the request at all, every query is scoped to the session's own `clientId`. The remaining acceptance tests (ClientKeeper rejecting unauthenticated/wrong-role requests) belong to that repo.
- [x] Client Hub shows exactly one "what do I do now" action per stage; no future commercial offers before unlock (verified: a `locked` offer row returns `null` from `/api/client/me`, confirmed by directly flipping a seeded offer's status in a local D1 and re-querying).
- [x] ₱1,499 offer content is DB-configurable (the schema and read path support it — `offers.content` is free-form JSON). `clientkeeper`'s unlock action now exists (built after this was originally written) and ships with clearly-marked placeholder ₱1,499/Essential copy until real content is supplied — see that repo's CLAUDE.md §3/open item #5. This app's dashboard rendering was verified against a placeholder offer row inserted directly into local D1.
- [x] Booking uses the real engine (`POST /api/client/schedule`, `GET /api/client/availability` — §10), verified end to end against a local D1; chat opens Messenger/Viber/WhatsApp. Resend now sends the payment-confirmation email (§1 item 11); the rest of the app-email set (discovery reminder, build started, website ready, etc.) is still not wired up — a later phase (§12).

**How this was tested:** entirely against a local `wrangler pages dev` + local D1 instance (gitignored `.dev.vars`/`wrangler.toml`, deleted after every session, never committed), since this sandbox cannot reach `api.workos.com` (same restriction hit throughout this project). A client was seeded end to end through the real webhook handlers (signed ganap.net payload → signed `invitation.accepted` payload), then a session cookie was hand-constructed using the same HMAC algorithm as `functions/_lib/session.ts` (the real cookie can only come from a live WorkOS OAuth exchange, which this sandbox can't perform) to drive Playwright screenshots of the dashboard across the discovery and post-presentation-with-offer states, the schedule modal, the website page (both "in progress" and "live" variants), and the account page. Test the real WorkOS OAuth handshake and cookie issuance end to end once deployed.

---

## 7.1 Required Cloudflare Pages environment variables

Set on the `clienthub` Cloudflare Pages project (never committed): `GANAP_SECRET` (the same signing secret already used by the marketing site's `/foryourbusiness` checkout project — this app's webhook is meant to replace that project's webhook target, not add a second secret), `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_WEBHOOK_SECRET` (from registering `https://account.altasme.com/api/webhooks/workos` in the WorkOS dashboard, subscribed to at least `invitation.accepted` — kept only as the now-dormant backstop per §1 item 11), `SESSION_SECRET` (a new, randomly-generated secret for this app's own session cookie signing — see §5.1; not shared with any other app or secret), `RESEND_API_KEY`/`RESEND_FROM_EMAIL` (§1 item 11's payment-confirmation email; best-effort — a missing pair just skips the email, logged, since the client/project/payment rows already committed are what actually matters). Optional: `DB` (the shared D1 binding — see §3; required in practice, since every endpoint here depends on it, but Cloudflare only calls it "optional" in the sense that a missing binding degrades gracefully rather than crashing the build). Note `WORKOS_API_KEY` is no longer read by the ganap webhook itself (only by `/api/auth-callback`'s code exchange) — it stays required at the app level, just not for that one function.

~~**Added [2026-09-07], the Pricing page (§12):** `GANAP_INTERNAL_UPSELL_SECRET`, `GANAP_INTERNAL_UPSELL_PROJECT_UUID` — a completely separate ganap.net project (`alta_internal_upsell`) from the `/foryourbusiness` one above, its own signing secret, never reused.~~ **RETIRED [2026-09-09] — see §17.** These two variables are no longer read anywhere in this app; every checkout now shares the single `GANAP_SECRET`/`GANAP_PROJECT_UUID` pair. Remove them from the Cloudflare Pages dashboard whenever convenient (leaving them set is harmless, just dead).

---

## 8. Guardrails

1. No client endpoint can change stage, offer, plan, or any commercial column, ever.
2. Locked offers are not returned by any client endpoint — not merely hidden in the UI.
3. ~~The full pricing table (beyond the currently-unlocked offer) is never exposed to a client endpoint.~~ **AMENDED [2026-09-07]** — this predates the Pricing page (§12), which is a deliberate, separate catalog the operator asked to be self-serve browsable/purchasable from post_presentation onward; it is not the same thing as an `offers` row. The rule that still stands, unchanged: a *locked* `offers` row's content is never returned before it's unlocked (guardrail #2 above), and no client endpoint can ever write a stage/offer/plan value it wasn't itself explicitly authorized to write (guardrail #1) — `/api/client/checkout-upsell` only ever creates a *new* `subscriptions` row via the webhook, it never lets a client mutate an existing one directly.
4. Account creation only ever links a WorkOS user to a `clients` row with a matching paid order behind it — a self-serve signup (or, rarely, an accepted invitation) for an email with no such row creates no link (§1 item 11).
5. D1 is reachable only through this app's own Functions — no public DB endpoint, no client-side credentials.
6. ~~Do not build real booking-system scaffolding before its spec is supplied~~ **RESOLVED [2026-09-07]** — the real spec arrived and the engine is built; see §10.
7. Do not build the resource/ebook library before it's scheduled for V1.1.

---

## 9. First-login welcome modal [2026-09-07]

A one-time welcome message (operator-supplied copy: brand intro, what the Hub is for, an honest "still in early development" heads-up) shown to a client the first time they land in the Hub, dismissible permanently.

- **Persisted server-side, not in `localStorage`.** A client may open the Hub from more than one device/browser, and the requirement is "seen this once, ever" — a per-browser flag would just make it reappear on a new device. `clients.welcome_dismissed_at` (nullable `TEXT`, `d1/schema.sql`) is `NULL` until dismissed, non-`NULL` forever after. `GET /api/client/me` exposes it to the frontend as a plain boolean, `client.hasSeenWelcome` — the raw timestamp isn't useful there.
  - **This is a genuine schema migration, not just an edit to `d1/schema.sql`.** That file's `CREATE TABLE IF NOT EXISTS` is a no-op against the already-created live `clients` table, so the new column needs a one-time manual migration against the real database: `ALTER TABLE clients ADD COLUMN welcome_dismissed_at TEXT;` — run it via the D1 Console (or `wrangler d1 execute <database-name> --remote --command "..."`) before deploying this change. Confirmed via `wrangler d1 execute ... --local` end to end that a fresh `CREATE TABLE IF NOT EXISTS` picks the column up correctly for a brand-new database; only an *existing* database needs the manual `ALTER TABLE`.
- **`POST /api/client/welcome-dismiss`** (`functions/api/client/welcome-dismiss.ts`) stamps `welcome_dismissed_at = now()` for the session's own `clientId` — same ownership pattern as every other `/api/client/*` endpoint (never a client-supplied id), idempotent (safe to call more than once).
- **`WelcomeModal.tsx`** is mounted once, in `Layout.tsx` (the shared shell every route renders inside), gated on `!me.client.hasSeenWelcome`. Copy lives in `content/site.ts`'s `WELCOME_MODAL` constant, matching this app's existing content-as-data convention. Dismissing it — either the `×` button, the primary "Got it, thanks!" button, `Escape`, or a backdrop click, all routed through one `handleDismissWelcome` — does two things: an optimistic local `locallyDismissed` state hides it instantly (no flash while the network call is in flight), and the real `POST /api/client/welcome-dismiss` call + `refresh()` (from `useMe()`) makes the dismissal durable. A failed dismiss call is best-effort — logged, not surfaced to the client — since the only consequence is the modal reappearing next login, which is a trivial retry, not a broken state.
- **How this was tested:** live, end to end, against a local `wrangler pages dev` + local D1 instance (gitignored `wrangler.toml`/`.dev.vars`, deleted after the test session, never committed) — a test `clients` row was seeded directly with `welcome_dismissed_at` left `NULL`, a session cookie hand-constructed with the same HMAC algorithm as `functions/_lib/session.ts` (matching the pattern already established in §7's own "How this was tested"), then driven through Playwright: confirmed the modal renders on first load, clicking "Got it, thanks!" hides it and the D1 row's `welcome_dismissed_at` is stamped with a real timestamp (queried directly afterward), and a full page reload afterward does *not* re-show it.

---

## 10. Real booking engine [2026-09-07]

Replaces the interim "submit preferred times, staff calls you" behavior (§1 item 6, §8 guardrail 6 — both now resolved) with a real calendar: the client picks an exact discovery-call slot themselves against staff-defined availability; presentation scheduling stays entirely staff-driven, per the operator's explicit split, but shares the same conflict-checking grid so the two can never double-book.

**Fixed business rules** (confirmed with the operator, not configurable per-request): every session is **45 minutes** with a mandatory **15-minute buffer** after it, so the effective grid cadence is **60 minutes**. All times are **Asia/Manila (UTC+8, fixed — no DST)**. A client can book a discovery call **exactly once at a time** — rebooking always replaces the existing booking (upsert), never creates a second row — and must pick a **future** slot to reschedule into. Staff set a meeting link that only the client can see (never writable by the client themselves). Presentation date/time is **staff-set only**, never client-bookable.

**Availability model: a recurring weekly template, not individual dates** (confirmed with the operator over a manual date-by-date alternative) — `availability_rules` (new table, `d1/schema.sql`): `day_of_week` (0=Sunday..6=Saturday) + `start_time`/`end_time` ("HH:MM", Manila-local). A day can have more than one rule (e.g. a lunch-break split). No one-off exception/holiday-closure mechanism exists yet — deliberately out of scope for this pass; if the operator wants specific dates closed later, add a small `availability_exceptions` table rather than forcing it through the weekly template (which would affect every week, not just one).

**The math lives in `functions/_lib/scheduling.ts`** (duplicated into `clientkeeper` per this project's "reuse the pattern, not the code" convention — clientkeeper's copy is smaller, since it only needs the conflict rule, not the full slot-grid generator):
- `generateCandidateSlots(rules, now)`: every bookable slot start (UTC ms) within `BOOKING_HORIZON_DAYS` (21) that clears `MIN_LEAD_MINUTES` (120 — a client can't book a call starting in the next two hours). Manila-local calendar math is done with plain UTC-ms arithmetic (`+8h`/`-8h`), not an `Intl`/timezone-data lookup — a fixed, DST-free offset needs none of that, and it keeps the function pure/synchronous.
- **Conflict rule, derived once and reused everywhere**: two sessions conflict iff their start times are **less than 60 minutes apart, in either direction** (`slotsConflict`). This single symmetric check is mathematically equivalent to "no session may start inside another's 45-minute occupied window AND at least a 15-minute gap is kept on both sides" — treating every session as reserving a full 60-minute block starting at its own start time makes the two-sided gap requirement fall out of one comparison rather than needing separate before/after interval-overlap logic. Verified directly (`npx tsx`, no D1 needed): exact-same-time conflicts, 59 min apart conflicts, 60 min apart does not, 61 min apart does not — all four match the intended rule exactly.
- This conflict rule is what lets clientkeeper's presentation scheduling (staff typing an arbitrary time, not picking from a generated grid) share the same "no double-booking" guarantee as the client's own grid-constrained booking, with no separate interval-overlap logic needed for the free-form case.

**`GET /api/client/availability`** (`functions/api/client/availability.ts`) returns open discovery-call slots: `generateCandidateSlots()` against the live `availability_rules`, minus every `scheduled`, non-null `scheduled_at` across **both** `discovery_sessions` and `presentations` — deliberately **not** scoped to the caller's own `client_id`, since this is one shared, business-wide calendar (one team doing every discovery call and presentation), not a per-client resource. Only ever exposes slot start times, never who holds a taken slot.

**`POST /api/client/schedule`** (rewritten, same route as the old interim endpoint) is the one write path for a discovery booking — body `{ startTime }`. Upserts the caller's project's `discovery_sessions` row (create on first booking, update in place on reschedule — there is only ever one row, which is exactly the "book once, reschedule replaces it" rule) after **re-validating server-side against the live rules and current bookings**, never trusting a client-supplied time just because it once appeared in an availability response — time has passed and another client may have taken it. A last-moment conflict (`409`, excluding the caller's own existing session so rescheduling to a nearby time isn't blocked by itself) is a real, deliberately accepted small race window: two clients could in principle hit this within the same instant, but for a low-volume small-business booking system this is an acceptable tradeoff over distributed locking. Verified live against a local D1: booking, rescheduling (confirmed only one row ever exists via a direct query), rejecting a non-grid-aligned time (`400`), and rejecting a slot another client already holds (`409`, and confirmed that slot then disappears from `/api/client/availability`).

**`GET /api/client/me`** now also returns `discovery.meetingLink` / `presentation.meetingLink` (both nullable, staff-set only) alongside the existing `scheduledAt`/`externalStatus` fields.

**`src/components/BookingModal.tsx`** replaces the deleted `ScheduleModal.tsx` (which handled both discovery and presentation via a `type` prop and a plain preferred-times textarea) — discovery-only now, since presentation never gets a client modal at all. Fetches `/api/client/availability`, groups slots by Manila-local calendar day (`Intl.DateTimeFormat` with `timeZone: "Asia/Manila"` — safe here since this is browser-side *display* formatting only, not the authoritative slot math, which stays server-side in Workers-compatible plain arithmetic), and re-fetches the list on a `409` so a slot someone else just took doesn't sit there looking pickable. `DashboardPage.tsx`'s discovery card shows "Schedule a Call" before a booking exists and "Reschedule Call" after, plus the scheduled date/time and a "Join the call" link once `meetingLink` is set; the presentation cards (`ready_for_presentation`/`presentation` stages) lost their old client-facing scheduling button entirely and just display whatever staff set, once set.

**ClientKeeper side** (staff): `GET/POST /api/app/availability` + `DELETE /api/app/availability/:id` (`functions/api/app/availability/`) is plain CRUD on the weekly rules, no role restriction (matches this codebase's existing precedent — no endpoint anywhere restricts by specific staff role beyond "any authenticated staff"). A new **Availability** card on `SettingsPage.tsx` lists rules grouped by day with a small add-rule form (`<input type="time">`, which already returns "HH:MM" in the exact format the backend expects). `discovery/[id].ts` and `presentations/[id].ts`'s `PATCH` both gained a `meetingLink` field and now re-validate a staff-supplied `scheduledAt` against the same conflict rule (`409` on collision) — staff can override a discovery session's time directly, and it's just as protected against double-booking as the client's own booking flow. **`POST /api/app/presentations`** (new — this table previously had no creation endpoint at all, since only the now-removed client-side interim flow ever created one) creates the first presentation for a project: `{ projectId, scheduledAt, meetingLink? }`, conflict-checked against the shared grid, rejected `400` if the project already has one (update the existing row instead). `ClientDetailPage.tsx`'s Presentation card now shows a `SchedulePresentationForm` (plain `datetime-local` + meeting-link input) when no presentation exists yet, or a `RescheduleField` + `MeetingLinkField` alongside the existing status/notes editor once one does.

**How this was tested (ClientKeeper side):** live, end to end, against its own local `wrangler pages dev` + local D1 instance seeded from the same `d1/schema.sql` (gitignored `wrangler.toml`/`.dev.vars`, deleted after the session, never committed) — added an availability rule via the real endpoint and confirmed it round-trips through `GET`; rejected an invalid rule (`end_time` before `start_time`); created a presentation at a time that conflicted with an existing discovery session (`409`, correctly rejected) and at a clear time (`200`, correctly accepted); attempted a second presentation for the same project (`400`, correctly rejected — the "update instead" guardrail); confirmed `GET /api/app/clients/:id` returns both tables' `meeting_link`. Playwright screenshots confirmed `ClientDetailPage.tsx` renders the scheduled times, pre-filled meeting-link field, and reschedule input correctly, and that `SettingsPage.tsx`'s Availability card lists/adds/removes rules correctly.

**Known open items (not blocking, do not build speculatively):**
- No one-off availability exceptions (holidays, a single day off) — see the availability-model note above.
- `BOOKING_HORIZON_DAYS` (21) and `MIN_LEAD_MINUTES` (120) are reasonable operator-facing defaults, not confirmed numbers from the operator specifically — adjust in `functions/_lib/scheduling.ts` (both copies) if the real preference differs.
- Staff's `datetime-local` inputs (`RescheduleField`, `SchedulePresentationForm`) are interpreted in the *browser's own* local timezone, not forced to Asia/Manila — fine as long as staff are actually in the Philippines when entering a time, but not timezone-safe if that ever changes. Revisit with a proper Manila-locked time picker if staff ever operate from elsewhere.

## 11. Dashboard copy + stage visuals [2026-09-07]

Three small, purely presentational changes to `src/pages/DashboardPage.tsx`, all requested together as part of a larger "Client Hub-ClientKeeper improvements" batch (the other two items — a real purchasable pricing page and Account-page plan/renewal details — are separate, larger pieces of work tracked separately, not yet built).

- **Building stage** now shows a small looping "in progress" visual (`BuildingAnimation`, a browser-window-shaped frame with three `animate-bounce` dots — built entirely from Tailwind's existing bounce keyframe, no new dependency, no real screenshot since there's nothing real to show at this stage) alongside updated copy: "We are building your website. Average build time is 4–7 days. Once it's built, we'll present it to you."
- **Presentation stage** copy changed to "Your website is ready!" plus a line naming the scheduled date ("We've scheduled the presentation date on {day, date, time}") when `presentation.scheduledAt` is set. The meeting link is deliberately **withheld until the calendar day of the presentation itself** (`isPresentationToday()`, comparing Asia/Manila date-keys via `Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", ... })` on both the presentation's `scheduledAt` and `now` — a date-key comparison, not a 24-hour-window one, so "today" always means the presentation's own local day) — before that day, the client instead sees "We'll send you the meeting link via chat, or you'll see it here on the day of the presentation." Below that, `BlurredPreview` renders a heavily-blurred, purely-decorative CSS mockup (abstract bars/blocks, not a real screenshot standing in as one — this project's no-fabricated-screenshot guardrail is about real content faked as genuine, not an honestly-labeled teaser) captioned "Sneak peek — we don't want to spoil the surprise!", framed as the reason the real preview isn't shown yet.
- **Post-presentation stage's no-offer fallback** headline changed from "What's next?" to "Your website is now live!" — only the branch where `me.offer` is falsy; the branch that renders real DB-backed offer content (`me.offer.content.headline` etc.) is unchanged.

**How this was tested:** live, end to end, against a local `wrangler pages dev` + local D1 instance seeded from `d1/schema.sql` (gitignored `wrangler.toml`/`.dev.vars`, deleted after the session, never committed) driven via Playwright (`playwright-core` against the sandbox's preinstalled Chromium). Confirmed via screenshot: the building stage's copy and animation render correctly; the presentation stage with a **future** `scheduled_at` correctly hides the meeting link and shows the fallback copy + `BlurredPreview`; updating the same presentation's `scheduled_at` to today's Manila date and reloading correctly **reveals** the "Join the call →" link (`isPresentationToday()` verified true on the day, false before it); advancing the project's stage to `post_presentation` with no `offers` row present correctly renders "Your website is now live!".

---

## 12. Digital Growth Plans (Pricing page) [2026-09-07]

**⚠️ REQUIRED MIGRATION, run once against the live database before/after deploying this section's code** — this is a genuine schema migration, not just an edit to `d1/schema.sql`. `subscriptions` and `payments` both gained new columns below; `d1/schema.sql`'s `CREATE TABLE IF NOT EXISTS` is a no-op against the already-existing live tables, so those columns never appeared there automatically. This exact gap caused a real production 500 on `GET /api/client/me` (2026-09-07) — its new subscriptions query selects columns that didn't exist yet on the live DB, which D1 throws on and Cloudflare turns into an uncaught-exception 500. Run via the D1 Console (or `wrangler d1 execute <database-name> --remote --command "..."` per line):

```sql
ALTER TABLE payments ADD COLUMN source TEXT NOT NULL DEFAULT 'foryourbusiness_299' CHECK (source IN ('foryourbusiness_299', 'internal_upsell'));

ALTER TABLE subscriptions ADD COLUMN item_type TEXT NOT NULL DEFAULT 'plan' CHECK (item_type IN ('plan', 'addon'));
ALTER TABLE subscriptions ADD COLUMN item_id TEXT NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD COLUMN item_name TEXT NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT 'one_time' CHECK (billing_cycle IN ('one_time', 'annual', 'monthly'));
ALTER TABLE subscriptions ADD COLUMN amount_php INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN renewal_amount_php INTEGER;
ALTER TABLE subscriptions ADD COLUMN next_renewal_date TEXT;
ALTER TABLE subscriptions ADD COLUMN payment_id TEXT REFERENCES payments(id);

CREATE INDEX IF NOT EXISTS idx_subscriptions_client_id ON subscriptions(client_id);
```

Verified end to end against a local D1 instance seeded with the exact pre-migration schema (old `payments`/`subscriptions` shape, one pre-existing row each): all statements applied cleanly, the pre-existing rows backfilled with sane defaults (`item_type='plan'`, `amount_php=0`, `source='foryourbusiness_299'`, etc. — nothing broke on old rows), a fresh insert matching `functions/api/webhooks/internal-upsell.ts`'s exact column list succeeded, and the CHECK constraints correctly rejected an invalid `item_type` value. Only an *existing* database needs this manual step — a brand-new database created from the current `d1/schema.sql` picks up every column automatically via its `CREATE TABLE` statements, same as the `clients.welcome_dismissed_at` precedent in §9.

Post-presentation onward, ClientKeeper can now "reveal additional details" to the client in the form of a real Pricing page — transcribed from the operator's rate-card images (`ALTAVENTURES_RATES_2.zip`, 11 slides) into actual content, not raw images, per the operator's explicit instruction. Purchasing goes through a new, separate ganap.net project (`alta_internal_upsell`, credentials supplied in `Internal_Upsell.txt`) — not the `/foryourbusiness` project.

**Scope decisions, resolved via `AskUserQuestion` before any code was written** (three real forks, none obvious from the request alone):
1. **Purchasable scope:** the operator chose the largest option — every priced item on the rate card gets its own checkout, plans and add-ons alike (not just the 4 core plans). Items marked "Subject to quote" or "Client-paid + setup" (Custom Development, Additional Media Storage, High-Bandwidth, Additional Domain, Advanced SEO, Expedited Development, Complex/Scaled Systems) stay non-purchasable — there's no fixed number to charge for those without fabricating one, so they get a "Request a Quote" button that opens `ChatModal` instead, prefilled with the item name.
2. **Renewal model:** manual. ganap.net's documented API (`Internal_Upsell.txt`) is a one-time checkout session with no subscription/auto-charge endpoint — nothing bills a client automatically, ever. Instead, `subscriptions.next_renewal_date`/`renewal_amount_php` are computed at purchase time and surfaced on the Account page; the client clicks "Renew Now" when they're ready, which starts a fresh checkout for `renewal_amount_php` specifically (see the amount-bug note below).
3. **Offers vs. Pricing:** coexist. The existing staff-curated `offers` table/mechanism (a single targeted nudge in the dashboard's "What's Next" card) is untouched; Pricing is a separate, always-there nav page for self-serve browsing once unlocked. Guardrail #3 in §8 was amended accordingly — it used to forbid exposing "the full pricing table" to any client endpoint, written before this page existed.

**Master comparison grid (rate-card slide 1) is the transcription source of truth**, not the four individual per-plan slides (2-5) — those repeat most of the same content but occasionally disagree in small ways (e.g. the Starter slide's own "what's not included" list names "Support" as excluded, while the master grid's Starter row gives Support the value "Basic"); the master grid wins since it's the one head-to-head comparison meant to be read as a whole. The per-plan slides are used only for tagline copy.

**Data model:** `src/content/pricing.ts` (frontend display catalog: `PLANS`, `ADDON_CATEGORIES`, full included/excluded lists, taglines) and `functions/_lib/pricing.ts` (server catalog: id → `chargeNowPhp`/`renewalPhp`, the only source of truth for what a checkout actually charges) are deliberately two separate files with matching ids, not one shared import — this codebase's established convention keeps `functions/` and `src/` from cross-importing (see `src/lib/api.ts`'s own duplicated `Stage` type rather than importing `functions/_lib/stages.ts`'s). Add/rename an id in one file, update the other in the same change.

**`chargeNowPhp` vs `renewalPhp` — a real billing bug caught and fixed during this build:** for an annual plan (Essential/Business), `chargeNowPhp` bundles the upfront fee plus the first year combined (Essential: ₱1,500 + ₱4,200 = ₱5,700), matching the rate card's own "Upfront Payment" + "/year" split shown as two numbers on one card. The Account page's "Renew Now" button was first wired to call the same `/api/client/checkout-upsell` endpoint with just `{ itemId }` — which would have silently re-charged the full ₱5,700 (including the upfront fee a second time) on every renewal instead of just the ₱4,200 annual fee. Fixed by adding an `isRenewal` boolean to the request body: the endpoint charges `renewalPhp` instead of `chargeNowPhp` only when `isRenewal` is true *and* the item actually has a `renewalPhp` (a request for a non-renewing item's "renewal" just falls back to `chargeNowPhp`, which only matters for a direct API call bypassing the UI's own gated button). `AccountPage.tsx`'s `handleRenew` passes `isRenewal: true`; the Pricing page's "Get Started"/"Add" buttons don't. Basic's own renewal is its ₱750/year domain fee (its ₱1,500 build itself is genuinely one-time, per the rate card slide 3) — the same `isRenewal` flag handles this correctly too, since `findCatalogItem("basic").renewalPhp === 750`.

**One active plan at a time, add-ons stack:** `subscriptions.item_type` distinguishes `'plan'` from `'addon'`. The webhook (`functions/api/webhooks/internal-upsell.ts`) supersedes any existing active `'plan'` row (`status = 'cancelled'`, `ended_at = now`) before inserting the new one whenever a plan purchase lands — verified live: purchasing Business after Essential correctly left Essential `cancelled` and Business the sole `active` plan row. Add-ons never supersede each other; a client can hold any number of active add-on rows simultaneously.

**`functions/api/client/checkout-upsell.ts`** (`POST`, body `{ itemId, isRenewal? }`): looks up the amount from `functions/_lib/pricing.ts` server-side — never trusts a client-supplied amount, same posture as the marketing site's `/foryourbusiness` checkout. Re-checks the `post_presentation`-or-later stage gate independently of the UI (`FORWARD_SEQUENCE` from `functions/_lib/stages.ts`) — a client hitting this endpoint directly before that stage gets a `403`, not just a hidden button; verified live (`discovery` stage → `403`, `post_presentation` → passes through to the network call). Metadata sent to ganap.net includes `clientId` (how the webhook finds the right client — far more reliable than an email lookup for an already-authenticated existing client) and `itemId`.

**`functions/api/webhooks/internal-upsell.ts`**: same signature-verification/idempotency shape as the existing `functions/api/webhooks/ganap.ts`, confirmed against `Internal_Upsell.txt`'s documented payload. Writes a `payments` row (`source = 'internal_upsell'`, a new column distinguishing it from `'foryourbusiness_299'`), supersedes-or-inserts the `subscriptions` row as described above, logs a `client_activity` row, and sends a Resend confirmation email (`upsellPurchaseEmail()` in `functions/_lib/email.ts`) naming the renewal date/amount when the item has one. Idempotency verified live (replaying an identical signed payload left `subscriptions` at the same row count, no duplicate).

**IMPORTANT — operator action needed before this goes live:** the ganap.net dashboard for `alta_internal_upsell` is configured with webhook URL `https://altasme.com/internalupsell` (the *marketing site's* domain, per `Internal_Upsell.txt`). This handler instead lives in Client Hub, for the same reason the `/foryourbusiness` webhook was deliberately repointed from `altasme.com` to `account.altasme.com` once Client Hub existed (see the marketing site's own `CLAUDE.md` §19 correction) — a payment that updates a client's plan belongs with the client data it's updating, not duplicated into a database the marketing site has no reason to own. **Repoint this project's webhook URL in the ganap.net dashboard to `https://account.altasme.com/api/webhooks/internal-upsell`** before any real purchase can be processed; no deliveries reach this handler until that's done.

**`GET /api/client/me`** gained two fields, computed once and shared by both the Pricing page and the Account page's plan card: `pricingUnlocked` (mirrors the same stage gate the checkout endpoint enforces — this copy is display-only, a convenience, not the actual security boundary) and `subscriptions` (only ever `status = 'active'` rows). `Layout.tsx`'s nav only renders the "Pricing" link when `pricingUnlocked` is true.

**`src/pages/PricingPage.tsx`**: plan cards (with a "Your Current Plan" badge when an active subscription matches, per `activeByItemId` built from `me.subscriptions`) plus every add-on category from the rate card, each with its own Buy/Add/Request-Quote button depending on `purchasable`. A real bug was caught and fixed here during testing: an unconditional `useEffect(() => refresh(), [])` on mount caused an **infinite render loop** — `MeContext.tsx`'s `MeProvider` unmounts its children entirely while `status === 'loading'`, so calling `refresh()` on every fresh mount of `PricingPage` re-triggered the same mount effect forever once the fetch resolved and remounted the page. Fixed by removing the auto-refresh entirely (ganap.net's `successRedirectUrl` is a real browser navigation back to `/pricing`, not client-side routing, so `MeProvider` already fetches fresh `me` on that reload without any help) and replacing it with a manual "Refresh" link, since the webhook can still land a few seconds after the redirect (same lag already documented for the marketing site's `/foryourbusiness` thank-you page). Confirmed via Playwright: the request count to `/api/client/me` settled at exactly 1 after the fix (previously dozens within 3 seconds).

**`src/pages/AccountPage.tsx`** gained a "Your Plan" card (`YourPlanCard`), rendered only when `me.subscriptions.length > 0`: the active plan's name/price/billing cycle, a "Renews {date} — ₱{amount}" line with "Renew Now" when the plan has a `renewal_amount_php`, and a list of active add-ons with their own renewal lines/buttons where applicable.

**How this was tested:** live, end to end, against a local `wrangler pages dev` + local D1 instance (gitignored `wrangler.toml`/`.dev.vars`, deleted after the session, never committed) — `npx wrangler d1 execute --local --file=./d1/schema.sql` against a fresh local database, a hand-seeded test client/project at `post_presentation`, and a hand-constructed session cookie matching `functions/_lib/session.ts`'s exact HMAC algorithm (the same established pattern used throughout this project). Verified: `/api/client/me`'s `pricingUnlocked` flips correctly across stages; `/api/client/checkout-upsell` rejects an unknown item (`400`), rejects the pre-gate stage (`403`), and reaches the real ganap.net network call correctly for a valid item (`502` in this sandbox specifically, since `convex-top-api.ganap.net` is proxy-blocked here — the same limitation hit throughout this project's ganap.net work); the webhook rejects a forged signature (`401`) and accepts a correctly-signed `transaction.paid` payload (`200`), correctly writing `payments`/`subscriptions`/`client_activity` rows and correctly computing `next_renewal_date` one year out; a second, different plan purchase correctly cancelled the first plan's row while leaving it as the sole active one; a replayed identical webhook payload correctly no-op'd. Playwright screenshots confirmed the Pricing page renders all plans/add-ons with the correct "Your Current Plan" badge on the actually-active plan, and the Account page's "Your Plan" card shows the right name/price/renewal date/"Renew Now" button. **A note on this sandbox's browser testing specifically:** Chromium here was silently routing all `localhost`/`127.0.0.1` traffic through the sandbox's own agent proxy despite `NO_PROXY` listing loopback addresses, causing every `page.goto()` to hang until timeout — fixed by launching with `--no-proxy-server`; worth remembering for any future Playwright work in this environment.

**Known open items (not blocking, do not build speculatively):**
- **The real end-to-end ganap.net call was never verified live** (this sandbox cannot reach `convex-top-api.ganap.net`, same limitation as every other ganap.net integration in this ecosystem) — the operator should click through one real test-mode purchase once deployed, the same two-step verification pattern already used for the `/foryourbusiness` Payment Portal.
- **The ganap.net webhook URL still needs repointing** — see the "IMPORTANT" note above. Nothing purchased on this page reaches Client Hub's database until that's done.
- **Legal review**: the Digital Growth Plans pricing/terms shown here haven't been reviewed by a lawyer, same caveat already standing for the `/foryourbusiness` ₱299 offer's terms.
- **No proration or mid-cycle plan-change logic.** Switching from Essential to Business mid-year charges the full Business `chargeNowPhp` (upfront + first year) again rather than crediting the unused portion of Essential — acceptable for V1 given how rarely a mid-year switch is expected, but worth a deliberate decision if it comes up for real.
- **No Resend "renewal due soon" reminder email yet** — `next_renewal_date` is tracked and displayed, but nothing proactively emails the client as it approaches. Add one if the operator wants it; don't build it speculatively before they ask.

---

## 13. Dashboard/Pricing/Account refinements + Starter-plan auto-assignment [2026-09-07]

A second round of feedback on §11/§12, all in `DashboardPage.tsx`/`PricingPage.tsx`/`AccountPage.tsx` unless noted:

- **Presentation stage meeting link is no longer withheld until the day of presentation.** §11's `isPresentationToday()` gate is removed entirely — the meeting link now shows as soon as staff set it in ClientKeeper, regardless of the scheduled date. Verified live: a presentation dated over a year in the future with a meeting link set correctly showed "Join the call →" immediately (previously this stayed hidden until the calendar day matched).
- **The "What's Next" badge is now "We're Live!"**, and the post-presentation card (stages `post_presentation`/`offer_unlocked`/`conversion`/`essential_upsell`) was restructured to always show: the headline "Your website is now live!", the live `project.websiteUrl` as a real link (when set), a "✓ Online and up 24/7" line, and a "Got questions? → Chat with Your Developer" block — all unconditionally, not just in the no-offer fallback. A staff-curated `offers` row (when one exists) now renders as an additional section below the live-site info rather than replacing it, so the "your site is live" facts are never hidden behind a commercial offer. The old "We'll reach out with next steps shortly." line is gone.
- **Add-ons are chat-only, not self-checkout** — walked back from §12's "core plans + add-ons all purchasable" decision. Every add-on's price is still shown (transparency), but the CTA is now uniformly "Chat with Developer" (`openAddonChat()`, a price-aware WhatsApp/Messenger/Viber prefill via `ChatModal`) regardless of `item.purchasable`; the `handleBuy()`/checkout-upsell path is now only reachable from the 4 core plan cards. The backend (`functions/api/client/checkout-upsell.ts`, `functions/_lib/pricing.ts`) is untouched — add-on catalog entries still exist and are still technically chargeable by id, just not reachable from any UI button anymore.
- **"Payment is not configured yet" diagnosis**: this error (seen live) meant `GANAP_INTERNAL_UPSELL_SECRET`/`GANAP_INTERNAL_UPSELL_PROJECT_UUID`/`DB` weren't all set on the Cloudflare Pages project — see §7.1. `checkout-upsell.ts` now logs exactly which of the three is missing (`console.error`) instead of a generic message, so this is diagnosable from Cloudflare's Functions logs next time without guessing.
- **Account page "Your Plan" card now shows what the plan actually includes** — the full `included` feature checklist from `content/pricing.ts`'s matching `PLANS` entry (looked up by `subscriptions.item_id` via the exported `findPlan()`), not just the name/price/renewal info §12 originally shipped. Renders nothing extra if the plan id isn't found in the catalog (defensive — a staff-overridden or legacy plan id should never crash the page).
- **Every new client now starts on the Starter Plan automatically.** `functions/api/webhooks/ganap.ts` (the `/foryourbusiness` ₱299 webhook) now writes an active `subscriptions` row (`item_id: "starter"`, looked up from `functions/_lib/pricing.ts` rather than hardcoded) alongside the existing client/project/payment rows it already created — but only for a genuinely new client (`!existingClient`); a returning client paying for a second project keeps whatever plan history they already have. Verified live: a fresh webhook payload for a brand-new email correctly produced an active Starter Plan subscription row.
- **Staff can override a client's plan** — see ClientKeeper's CLAUDE.md §7 for the `set-plan` endpoint this pairs with. `me.subscriptions` and the Account/Pricing pages read the resulting row exactly the same way whether it came from a real ganap.net purchase or a staff override (the only difference is `payment_id` is `NULL` on an override row).

**How this was tested:** live, end to end, against a local `wrangler pages dev` + local D1 instance (gitignored `wrangler.toml`/`.dev.vars`, deleted after the session, never committed). Simulated a brand-new client's `/foryourbusiness` webhook and confirmed the Starter Plan subscription row; simulated an Essential Plan purchase via the internal-upsell webhook and confirmed the Account page renders its full feature list + renewal date; Playwright screenshots confirmed the presentation stage's meeting link shows regardless of date, the post-presentation card matches the new copy exactly (badge, live link, checkmark line, "Got questions?", no leftover "We'll reach out" text), and every Pricing page add-on shows a price + "Chat with Developer" button with no "Add" buttons remaining.

---

## 14. URL scheme bug, downgrade rule, and Basic plan pricing correction [2026-09-07]

Three fixes/changes on top of §13, all found from real usage:

**Website URL relative-link bug.** A URL entered without a scheme (e.g. `imago.altasme.com`, typed into ClientKeeper's website field) rendered as `<a href="imago.altasme.com">`, which browsers resolve as a *relative* URL against the current page — it opened `https://account.altasme.com/imago.altasme.com` instead of `https://imago.altasme.com`. Fixed in two places: canonically, ClientKeeper's `functions/api/app/projects/[id]/website.ts` now normalizes on save (prepends `https://` if the value doesn't already start with `http(s)://`); defensively, `src/lib/url.ts`'s `ensureAbsoluteUrl()` is applied at every render site in both apps (clienthub's `DashboardPage.tsx`/`WebsitePage.tsx`, ClientKeeper's `ClientDetailPage.tsx`) so a URL already stored without a scheme before this fix self-heals without needing a re-save. Verified live: a project seeded with `website_url = 'imago.altasme.com'` (the un-normalized legacy shape) rendered `href="https://imago.altasme.com"` correctly on the client Dashboard.

**Clients cannot downgrade themselves, and the UI never tells them the concept exists.** Every client already has an active plan (Starter, at minimum, per §13's auto-assignment) — a move to a lower tier is always a downgrade, never a first purchase, and only staff can do that (ClientKeeper's `set-plan` override, §7 there — unrestricted by design, staff are fully trusted). Two layers, per this project's "hiding in the UI is a convenience, the real boundary is server-side" convention:
- **Real boundary:** `functions/api/client/checkout-upsell.ts` looks up the client's current active plan's tier (`PLAN_TIERS` — a new export in `functions/_lib/pricing.ts`: `starter: 0, basic: 1, essential: 2, business: 3`) and rejects (`403`) any plan purchase whose tier is lower, whether or not the UI would ever have offered it. A renewal of the client's own current plan is never affected (same tier, never less than). The rejection message is deliberately generic ("This plan isn't available for your account right now") — it doesn't name "downgrade" as a concept, since a client hitting this at all only got there via a direct API call the UI never exposes.
- **Display:** `PricingPage.tsx` doesn't show a disabled button or a "contact us to downgrade" message for a lower-tier plan (an earlier pass tried that and the operator explicitly rejected it — **"Dont put a contact us to downgrade. We dont let the customers know that"**) — it simply doesn't render the plan card at all for a client whose current tier is higher. `visiblePlans` filters `PLANS` down to tiers `>= currentTier` before mapping (Custom Development, which has no tier, always shows). Verified live: an Essential-plan client's Pricing page rendered only Essential/Business/Custom — Starter and Basic cards were completely absent, not disabled.

**Basic plan pricing corrected** (the operator's own words: "Basic plan is not 1500 one time. It's now 1500 yearly (Basic domains only — premium domains subject to quote)"): Basic changed from a ₱1,500 one-time build + a separate ₱750/year domain-renewal line to a single **₱1,500/year** plan, `billing: "annual"`, `chargeNowPhp: 1500`, `renewalPhp: 1500` — no upfront component, unlike Essential/Business. Updated in both `content/pricing.ts` and `functions/_lib/pricing.ts` here, and ClientKeeper's `functions/_lib/pricing.ts` + `PLAN_OPTIONS` display label. **Domain renewal is now described as bundled into every plan's own annual fee** (all three paid plans' `domainRenewalNote` reads "Includes domain renewal (basic domains). Premium domains subject to quote.") rather than tracked as a separate figure — resolving the ambiguity §12 had flagged as a deliberate simplification; the operator's correction confirms renewal was never meant to be a second line item. A premium (non-basic) domain costs more than this, but that's a quote, not a fixed catalog price, so it isn't modeled as its own SKU.

**Known gap, not yet fixed at the time of this note:** clients who existed *before* §13's auto-Starter-assignment shipped have no `subscriptions` row at all, so their Account page shows nothing under "Your Plan" — this looked like the feature was never built, but it's a data gap, not a code bug (confirmed live: `me.subscriptions` returns `[]` for such a client even though `pricingUnlocked` is correctly `true`). The fix is a one-time backfill, given to the operator to run against the live database (not run automatically by this codebase, same as every other D1 migration in this project):

```sql
INSERT INTO subscriptions (id, client_id, plan, status, started_at, item_type, item_id, item_name, billing_cycle, amount_php, payment_id)
SELECT lower(hex(randomblob(16))), c.id, 'Starter Plan', 'active', c.created_at, 'plan', 'starter', 'Starter Plan', 'one_time', 299, NULL
FROM clients c
WHERE NOT EXISTS (
  SELECT 1 FROM subscriptions s WHERE s.client_id = c.id AND s.item_type = 'plan' AND s.status = 'active'
);
```

Verified idempotent (safe to re-run — the `NOT EXISTS` guard skips clients who already have an active plan, whether from a real purchase or this same backfill) and correct (a client with no plan row gets exactly one Starter Plan row; the Account page then renders it immediately).

**Payment configuration checklist [operator action, 2026-09-07]:** the "Payment is not configured yet" error reported live traces to missing Cloudflare Pages environment variables — `GANAP_INTERNAL_UPSELL_SECRET` and `GANAP_INTERNAL_UPSELL_PROJECT_UUID` (credentials from `Internal_Upsell.txt`: the project `alta_internal_upsell`, secret `whsec_...`, project UUID `78314cd0-3b22-4f1b-bf91-44faf1355a3a`) were never set on the `clienthub` Cloudflare Pages project. Two separate things both need to be done before a real purchase can complete, and neither is something this codebase can do for itself:
1. Set `GANAP_INTERNAL_UPSELL_SECRET` and `GANAP_INTERNAL_UPSELL_PROJECT_UUID` in the Cloudflare Pages dashboard (clienthub project → Settings → Environment variables → Production, and Preview if used), then trigger a new deployment (env var changes need a fresh deployment to take effect for Pages Functions).
2. Repoint the `alta_internal_upsell` ganap.net project's webhook URL from `https://altasme.com/internalupsell` (its current dashboard setting, the marketing site's domain) to `https://account.altasme.com/api/webhooks/internal-upsell` — see §12's "IMPORTANT" note; this was already flagged there and doesn't yet appear to be done.

**How this was tested:** live, end to end, against a local `wrangler pages dev` + local D1 instance (gitignored `wrangler.toml`/`.dev.vars`, deleted after the session, never committed). Confirmed the URL fix, the downgrade rejection (`403` for Basic/Starter from a Business-plan client, passthrough-to-network for a same-plan renewal), the visible-plans filtering (Essential-plan client sees only Essential/Business/Custom), and the backfill SQL (idempotent, correctly assigns Starter to a client with no plan row, Account page picks it up immediately).

---

## 15. Interactive booking calendar + full impeccable audit [2026-09-07]

**`src/components/BookingModal.tsx` was rebuilt from a flat day-grouped time-pill list into a real interactive month-grid calendar**, per the operator's request ("Can we change the date and time picker into an interactive calendar?"). Available slots (`fetchAvailability()`) are grouped by Manila calendar day into a `Map<dateKey, isoTimes[]>`; the modal renders a standard month grid (weekday header row + 7-column day grid) with prev/next month navigation clamped to the range that actually has availability (`minMonth`/`maxMonth`, derived from the earliest/latest available day, not a hardcoded window). A day cell is disabled and dimmed if it has no slots, shows a small dot if it does, and gets a subtle ring if it's today; clicking an available day reveals that day's specific time-slot pills below the grid, exactly as before. On open, the calendar defaults to the month containing the *first* available slot (not literally today), so a client doesn't land on an empty current month while every real opening sits weeks out.

**Manila-timezone-safe date arithmetic, deliberately not `new Date(dateKey + "T00:00:00")`.** Two purpose-built formatters do the real work: `DATE_KEY_FORMATTER` (`en-CA`, `timeZone: "Asia/Manila"`) turns an ISO instant into a `"YYYY-MM-DD"` key for grouping/comparison — the same pattern already used elsewhere in this app (`DashboardPage.tsx`'s `isPresentationToday`). Calendar-grid math (`daysInMonth`, `firstWeekdayOfMonth`) operates purely on the Y/M/D components via `Date.UTC(...)`, which is safe specifically because Manila has no DST and this arithmetic never touches time-of-day. The one place a naive approach would have broken: rendering a selected day's label. Parsing `"2026-09-09T00:00:00"` as a plain `Date` interprets it as *local* midnight in whatever timezone the viewer's browser is in — for a viewer east of Manila that reinterprets to a different calendar day entirely. Fixed by feeding a `Date.UTC(year, month-1, day)` value into a `timeZone: "UTC"` formatter (`DAY_LABEL_FORMATTER`), so the already-resolved Manila day is displayed as-is with no further timezone conversion. Caught and fixed proactively during the build, before the operator ever saw it.

Verified live end to end against a seeded availability rule (Mon/Wed/Fri, 09:00–17:00 Manila): the month grid correctly dotted the right weekdays, clicking a dotted day revealed the correct hourly slots, and completing a booking correctly wrote `2026-09-09T02:00:00.000Z` (= 10:00 AM Manila) to `discovery_sessions.scheduled_at`.

### 15.1 Full impeccable anti-pattern audit, all Client Hub pages [2026-09-07]

Following the same "impeccable" tool already used earlier in this project against the marketing site's live pages, ran a full page × stage × viewport sweep against this app — the operator's explicit follow-up request ("Please also run impeccable in all pages" / "If you successfully run impeccable: Remove AI slops in the design and style, improve the overall design and style"). Impeccable's Puppeteer scanner has no built-in auth support and this app requires a session cookie on every page, so a disposable local scratch copy of the tool (never committed to any repo) was patched to accept `IMPECCABLE_AUTH_COOKIE`/`IMPECCABLE_AUTH_DOMAIN` env vars and inject the cookie via `page.setCookie()` before navigation — the same "patch a throwaway copy, never the real package" approach as the earlier marketing-site audit. Also needed `--no-proxy-server` in the launch args: this sandbox's Chromium silently routes `localhost` through the agent's own egress proxy despite `NO_PROXY` listing loopback addresses, which otherwise hangs every `page.goto()` — the same fix already noted for Playwright in §12.

Scanned `/`, `/website`, `/pricing`, `/account` at both desktop (1280×900) and mobile (390×844) viewports, cycling the seeded test project through all 8 reachable dashboard stages (`payment_received`/`account_created`/`discovery`/`building`/`ready_for_presentation`/`presentation`/`on_hold`/`completed`) for `/`. Three real, verified findings, all fixed:

- **`line-length` (Dashboard, discovery stage, desktop):** a body paragraph ran ~112 characters per line with no max-width. Fixed with Tailwind's `max-w-prose` (~65ch) — and, matching this project's established "fix the shared pattern everywhere, not just the flagged instance" convention (same approach as the marketing site's Lighthouse contrast pass), applied it proactively to every unconstrained body paragraph across `DashboardPage.tsx`, `WebsitePage.tsx`, and `PricingPage.tsx`'s locked-pricing-state message, not only the one instance the scanner happened to flag.
- **`nested-cards` (Dashboard, building stage, desktop):** `BuildingAnimation`'s small "browser window" visual sat inside its own `rounded-xl border border-ink/10 bg-paper-alt` wrapper, itself nested inside the outer `Card` (`rounded-2xl border bg-white`) — a card inside a card. Fixed by removing the wrapper's card chrome entirely and replacing it with a plain `border-t border-ink/10 pt-6` divider, per impeccable's own stated remedy ("use spacing, typography, and dividers instead of nesting containers").
- **`nested-cards` (Dashboard, presentation stage — desktop first, then a second real instance at mobile only):** `BlurredPreview` had the identical wrapper-card pattern as `BuildingAnimation` above, fixed the same way (chrome removed, `border-t` divider). Re-scanning at desktop came back clean, but the *same finding reappeared at the 390×844 mobile viewport* — this was not a fluke or a stale-cache issue; it was root-caused to a genuinely different element than the one just fixed. The "Sneak peek — we don't want to spoil the surprise!" pill (`rounded-full bg-white ... shadow-sm`) sits directly inside the outer `Card`. Impeccable's `checkLayout()` heuristic only flags an element as a nested "card" if it (a) has the shadow/border + radius/background combination *and* (b) its rendered box is at least 50×30px with 10+ characters of text. At desktop width the pill's text fits on one line, so its height stays under the 30px floor and it's never considered. At 390px width the same text wraps to two lines, pushing it just over that height threshold — so it started reading as a card-like element nested inside the dashboard `Card`, purely as a function of viewport width. Fixed by dropping `shadow-sm` from the pill's className: with neither a shadow nor a border, impeccable's `isCardLikeFromProps` check (`(hasShadow || hasBorder) && (hasRadius || hasBg)`) can no longer classify it as card-like at any width, and the pill is visually unchanged (the surrounding `bg-white/40` scrim already does the contrast work). Re-scanned clean at both viewports afterward, and confirmed visually via screenshot that the pill still reads correctly as a label overlay with no shadow.

All 8 stages × 2 viewports for `/`, plus `/website`/`/pricing`/`/account` at both viewports, came back clean (`[]`) after these three fixes. If a future component reintroduces a small badge/pill/label with `rounded + bg + shadow` sitting directly inside a bordered `Card`, watch for exactly this viewport-dependent failure mode — a heuristic keyed on rendered pixel height, not on markup structure, can pass at one width and fail at another purely from text wrapping.

**How this was tested:** the same local `wrangler pages dev` + local D1 instance + hand-constructed session cookie pattern used throughout this project (all test scaffolding — `wrangler.toml`, `.dev.vars`, `.wrangler/`, the local sqlite D1 file — deleted after the session, never committed). Playwright screenshots (390×844) confirmed the fixed pill and the flattened `building`/`presentation` cards look correct, not just pass the scanner.

### 15.2 Em dash cleanup, client-facing copy [2026-09-07]

Per the operator's instruction to remove em dashes everywhere, swept every actual rendered string (JSX copy, error/status messages, transactional email subjects and bodies) in both `clienthub` and `clientkeeper` — as distinct from code comments, which this codebase deliberately writes in a longer, em-dash-heavy documentation style throughout and were left untouched, matching how the marketing site's own no-em-dash rule (CLAUDE.md §18 there) was already scoped to authored copy, not comments. Fixed in `clienthub`: `AccountPage.tsx`'s plan-renewal line, `WebsitePage.tsx`'s building-stage body, `BookingModal.tsx`'s no-slots message, `MeContext.tsx`'s auth-error copy, and both transactional email subjects/bodies in `functions/_lib/email.ts` (payment-received, purchase-confirmed). Fixed in `clientkeeper`: `PaymentsPage.tsx`, `ClientDetailPage.tsx` (the discovery-session empty state and the stage-history reason annotation), the account-setup-reminder email subject, and the ₱1,499/Essential placeholder offer copy in `functions/api/app/offers/unlock.ts`. Left alone deliberately: the `"—"` used as a plain "no value" placeholder character in table cells across ClientKeeper's list pages (Leads, Clients, Discovery, Presentations, Payments, Offers, Dashboard) — that's a data-display convention, not prose punctuation, and isn't what the em-dash rule is aimed at. Rebuilt, linted, and typechecked both repos afterward (all clean) and re-ran the full impeccable sweep against `clienthub` to confirm the copy edits didn't reintroduce any of §15.1's findings.

---

## 16. Bill of Service [2026-09-08]

The operator's request: a payment-request generator, called "Bill of Service" — staff generate a branded, unique-link invoice with a fee breakdown and scope, send the link to a client (individual or corporate), the client sees it with no login required, and clicks through to pay via ganap.net. Generation lives entirely in ClientKeeper (see its CLAUDE.md §11); this app owns the two things ClientKeeper structurally can't: the public page nobody needs an account to view, and the ganap.net payment/webhook credentials.

**Architecture decision: no third ganap.net project** *(superseded [2026-09-09] — see §17: there's now only ONE ganap.net project for the whole app, not two)*. A Bill of Service payment originally reused the *same* `alta_internal_upsell` ganap.net project/secret as the Pricing page's Digital Growth Plans checkout, rather than standing up a dedicated project. Both were "charge an existing or prospective client a specific amount, outside the public `/foryourbusiness` ₱299 self-serve flow" — the webhook (originally `functions/api/webhooks/internal-upsell.ts`, since merged into `functions/api/webhooks/ganap.ts`) tells the purchase kinds apart by `metadata.kind`/`metadata.clientId`+`metadata.itemId`. `functions/_lib/ganap.ts` was factored out of `checkout-upsell.ts` (the request-signing + response-classification logic, previously duplicated inline) so the bill-checkout function could reuse it instead of a third copy; `checkout-upsell.ts` itself was refactored to call the shared helper too, with no behavior change. This factoring is what made the later full consolidation to one project (§17) a small, low-risk change instead of touching three independent implementations.

**New public routes, deliberately outside the client-session gate.** `src/App.tsx` was restructured: `/bill/:token` is now a sibling top-level route to the existing `MeProvider`-wrapped tree (an `AuthenticatedApp` component holding the old `<Routes>`), not nested inside it — `MeProvider` unconditionally hard-redirects an unauthenticated visitor to `/api/auth-start` (see `MeContext.tsx`), which would make a Bill of Service link sent to someone with no Client Hub account completely unusable. `functions/api/public/bill/[token].ts` (GET) and `functions/api/public/bill/[token]/checkout.ts` (POST) live outside `functions/api/client/` on purpose too, since that directory's `_middleware.ts` requires a session cookie and these must not.

- **`GET /api/public/bill/:token`**: returns only what the public page needs to render (never `client_id`, `created_by`, or any other internal field). Lazily flips a `pending` bill to `expired` on read if `expires_at` has passed — no cron job for a feature this low-volume; the public page is the only thing that ever reads a bill, so "flip on the read that would show it" is enough. Verified: a bill with a backdated `expires_at` correctly flips to `expired` on the very next GET, and stays that way.
- **`POST /api/public/bill/:token/checkout`**: re-validates `pending` + not-expired server-side (never trusts the client not to have hammered "pay" on a stale tab) before calling ganap.net for the bill's exact `total_amount`. `successRedirectUrl`/`failureRedirectUrl` both point back at the same public bill page (`?paid=1`/`?retry=1`) rather than a separate thank-you page, since the bill page already re-fetches live status. Customer email priority: an explicit `recipient_email` (set at bill-creation time) wins over a linked client's own account email, since staff may deliberately want a bill routed to a different contact (e.g. an accounting inbox) than the client's main address; falls back to the client's email if no override was given, and 500s with a clear log line if neither exists (shouldn't happen — ClientKeeper's create-bill validation already requires one or the other).
- **Webhook extension** (originally `functions/api/webhooks/internal-upsell.ts`, since merged into `functions/api/webhooks/ganap.ts` — see §17): branches on `metadata.kind === "bill_of_service"` *before* the clientId/itemId catalog-lookup path (bill payments have neither) — looks up the bill by `metadata.billId`, no-ops if already `paid` (idempotent on top of the existing `external_reference` dedup check every path shares), else inserts a `payments` row (`source: 'bill_of_service'`, `client_id` from the bill if linked else `NULL`) and flips the bill to `paid` with `paid_at`/`payment_id` set. Logs a `client_activity` row only when the bill has a linked client.

**`src/pages/BillPage.tsx`** — the branded public invoice, following the operator's exact required layout: "Bill of Service" header, `No: {billNumber} | Date: {issueDate}`, `Terms: Valid until {expiresAt}`, a From/To block (`From: Altaventures (TIN: ...)`; `To:` shows the recipient name plus, for a `corporate` bill only, an "Attn:" contact-person line and the recipient's own TIN if given), "Service Scope and Description" (optional narrative + the line-item breakdown), "Total Amount Payable", and a "Make a Payment Now →" button. The button is replaced entirely (never just disabled) by a status-appropriate message once the bill isn't payable: a green "✓ Paid" line for `paid`, an amber-badge "expired, message us" state with a `ChatModal` fallback for `expired`, and the same fallback for `cancelled`. A `?paid=1` return from ganap polls the bill every 3s for up to 30s if it's still showing `pending` (the webhook is async, at-least-once delivery, same gap this project always hedges for on every other payment-return page) rather than leaving the client staring at a stale "pending" state.

**The Altaventures TIN is reproduced verbatim as given: `"717-659--00000"`** (note the double dash) — this looks like it's missing a segment, but a tax id isn't something to silently "correct" by guessing digits, so it's stored exactly as supplied in `BillPage.tsx`'s `ALTAVENTURES_TIN` constant. **Confirm the real TIN and fix that one constant if it's wrong** before this ships to real clients.

**How this was tested:** live, end to end, across *both* repos at once — a real first for this project's local-testing pattern. `clienthub` and `clientkeeper`'s gitignored `wrangler.toml`s were pointed at the same `database_id` with `wrangler pages dev --persist-to <shared dir>`, so a bill created via ClientKeeper's API was immediately readable via clienthub's public endpoint on a different port, exactly mirroring how they share one real D1 database in production (all scaffolding deleted after the session, never committed). Verified: a corporate bill created in ClientKeeper was correctly fetched by clienthub's public GET (contact person, TIN, scope, line items, total all present); a forged webhook signature got a `401`, a correctly-signed `transaction.paid` with `metadata.kind: "bill_of_service"` flipped the bill to `paid` and created the matching `payments` row, and replaying the identical payload was a no-op (payments count stayed at 1); a backdated `expires_at` correctly flipped a bill to `expired` on read, and checkout on it, on a paid bill, and on a cancelled bill all correctly 400'd with the right message; the recreate-table CHECK-constraint migration below was tested in full isolation (old data preserved, new value accepted) before being written up for the operator. Playwright screenshots confirmed all four public states (`pending` with a working "Make a Payment Now" button, `paid`, `expired`, `cancelled`) plus the not-found state, at both desktop and mobile (390×844) widths.

**REQUIRED MIGRATION for the live database** (same "this file's `CREATE TABLE IF NOT EXISTS` is a no-op against an existing table" situation as every prior schema change in this project) — `payments.source`'s CHECK constraint needs a third value, which SQLite can't add via `ALTER TABLE`; the table has to be recreated. Running this for real against production (2026-09-09) took three attempts before landing on the version below; each failure was a genuine discovery about the live database's real shape, not a typo, so they're worth recording in full:

1. **Column order.** `SELECT *` matches columns by position, not name — and this table's real column order (built up over time via `ALTER TABLE ADD COLUMN`; confirmed via `SELECT sql FROM sqlite_master WHERE name='payments'` mid-incident) has `source` as the *last* column, not where a fresh `CREATE TABLE` would put it. A bare `INSERT ... SELECT *` got a CHECK-constraint failure on `source` even though every actual `source` value in the table was valid — a value from `raw_payload`'s position was landing in `source`'s slot instead. Fixed by naming every column explicitly on both sides of the copy.
2. **A real foreign key from `subscriptions`, not from `payments` itself.** The second attempt (explicit columns, and `client_id`'s own `REFERENCES clients(id)` dropped since it wasn't actually enforced and was hiding a stale reference) still failed with `FOREIGN KEY constraint failed` — this time from `subscriptions.payment_id REFERENCES payments(id)`, a real, live, enforced FK from an entirely different table. `ALTER TABLE payments RENAME TO payments_old` silently rewrites *other* tables' FK clauses that reference `payments` (SQLite does this automatically to avoid leaving a dangling reference) — so `subscriptions`' FK got rewritten to `REFERENCES payments_old(id)` mid-migration, and the later `DROP TABLE payments_old` then failed because `subscriptions` still had live rows pointing at it. Fixed by recreating `subscriptions` too, in the same migration, *after* the new `payments` table exists under its final name — so `subscriptions`' rebuilt FK correctly binds to the new table instead of a soon-to-be-dropped one. Dropping `subscriptions_old` before `payments_old` (nothing references `subscriptions` itself) avoids ever needing to disable foreign-key enforcement.
3. Confirmed via `SELECT name, sql FROM sqlite_master WHERE type='table'` that no other table references `payments` or `subscriptions`, so this fully accounts for the live FK graph — this version was then verified end to end in an isolated sandbox seeded with production's *exact* real table definitions (including a `subscriptions` row pointing at a `payments` row) before being handed back to the operator: old data preserved, the `subscriptions → payments` link correctly repoints at the rebuilt table (proved by inserting a new subscription against a newly-inserted payment, and confirming a bogus `payment_id` is still correctly rejected), and the new `source` value is accepted.

```sql
ALTER TABLE payments RENAME TO payments_old;

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  client_id TEXT,
  ganap_reference_number TEXT NOT NULL,
  external_reference TEXT UNIQUE,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'PHP',
  status TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'foryourbusiness_299' CHECK (source IN ('foryourbusiness_299', 'internal_upsell', 'bill_of_service')),
  raw_payload TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO payments (id, client_id, ganap_reference_number, external_reference, amount, currency, status, source, raw_payload, created_at)
SELECT id, client_id, ganap_reference_number, external_reference, amount, currency, status, source, raw_payload, created_at
FROM payments_old;

ALTER TABLE subscriptions RENAME TO subscriptions_old;

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id),
  plan TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'past_due')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  item_type TEXT NOT NULL DEFAULT 'plan' CHECK (item_type IN ('plan', 'addon')),
  item_id TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  billing_cycle TEXT NOT NULL DEFAULT 'one_time' CHECK (billing_cycle IN ('one_time', 'annual', 'monthly')),
  amount_php INTEGER NOT NULL DEFAULT 0,
  renewal_amount_php INTEGER,
  next_renewal_date TEXT,
  payment_id TEXT REFERENCES payments(id)
);

INSERT INTO subscriptions (id, client_id, plan, status, started_at, ended_at, item_type, item_id, item_name, billing_cycle, amount_php, renewal_amount_php, next_renewal_date, payment_id)
SELECT id, client_id, plan, status, started_at, ended_at, item_type, item_id, item_name, billing_cycle, amount_php, renewal_amount_php, next_renewal_date, payment_id
FROM subscriptions_old;

DROP TABLE subscriptions_old;
DROP TABLE payments_old;

CREATE INDEX IF NOT EXISTS idx_payments_client_id ON payments(client_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_client_id ON subscriptions(client_id);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  client_id TEXT REFERENCES clients(id),
  client_type TEXT NOT NULL CHECK (client_type IN ('individual', 'corporate')),
  recipient_name TEXT NOT NULL,
  recipient_contact_person TEXT,
  recipient_tin TEXT,
  recipient_email TEXT,
  scope_description TEXT,
  currency TEXT NOT NULL DEFAULT 'PHP',
  total_amount INTEGER NOT NULL,
  validity_days INTEGER NOT NULL DEFAULT 7,
  issue_date TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'cancelled')),
  notes TEXT,
  paid_at TEXT,
  payment_id TEXT REFERENCES payments(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bills_token ON bills(token);
CREATE INDEX IF NOT EXISTS idx_bills_client_id ON bills(client_id);

CREATE TABLE IF NOT EXISTS bill_line_items (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bills(id),
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bill_line_items_bill_id ON bill_line_items(bill_id);
```

This single script now also creates the `bills`/`bill_line_items` tables (previously documented as a separate "just run `d1/schema.sql`" step) — folded in here since they were, in practice, never actually applied before the `payments` migration was attempted, which is what caused the *original* 500 on ClientKeeper's Billing page in the first place. The D1 Console runs a pasted multi-statement block as one implicit transaction — confirmed live during attempt 1: when the `INSERT` failed partway through, the `RENAME`/`CREATE` from earlier in the same paste rolled back too, leaving the original `payments` table completely untouched rather than half-migrated. That's the safe failure mode; if a future run of this fails partway, check `SELECT name FROM sqlite_master WHERE type='table'` for a stray `_old` table before assuming data was lost — as of this writing, every failed attempt against production rolled back cleanly with zero data loss.

**Known open items:**
- **TIN needs confirming** — see above.
- **No email is sent to the client when a bill is created.** The operator's own description was "we can send the link to the client" (implying manual sharing via chat, matching this project's chat-first philosophy) rather than an automated email, so nothing was built for that — add it deliberately if the workflow turns out to want it.
- **No staff notification when a Bill of Service is paid**, beyond it showing as `paid` in ClientKeeper's Billing list next time someone looks. Same class of gap as the `/foryourbusiness` ₱299 flow's missing payment-confirmation email (marketing site CLAUDE.md §19) — pick up together if the operator wants one.

**[2026-09-09] Recipient email is now optional on bill creation** (ClientKeeper CLAUDE.md §13 — operator decision: staff share the link manually, so email shouldn't gate creating a bill). `functions/api/public/bill/[token]/checkout.ts`'s `customerEmail` resolution gained a third fallback: `bill.recipient_email || bill.client_email || "billing@altasme.com"` — previously a bill with neither hard-failed checkout with a 500 ("missing contact info"); now it always has *something* to hand ganap.net, since nothing in this app's own flow depends on that address being real or deliverable.

---

## 17. Consolidated onto a single ganap.net project [2026-09-09]

The operator's question: with three payment flows in this ecosystem (`/foryourbusiness` ₱299, Pricing-page upsells, Bill of Service) running through two separate ganap.net projects, could it just be one? Confirmed yes — ganap's `/v1/checkout` API takes `amount`, `successRedirectUrl`/`failureRedirectUrl`, and `metadata` per request rather than tying any of that to a specific project, so there was never a functional reason for two projects. The split was historical accretion: the Pricing page added a second project (`alta_internal_upsell`) rather than reusing the first, and Bill of Service (§16) then reused that second one rather than adding a third.

**What changed:**
- **Checkout call sites** (`functions/api/client/checkout-upsell.ts`, `functions/api/public/bill/[token]/checkout.ts`) now read `GANAP_SECRET`/`GANAP_PROJECT_UUID` instead of `GANAP_INTERNAL_UPSELL_SECRET`/`GANAP_INTERNAL_UPSELL_PROJECT_UUID` — the same credential pair the marketing site's `/foryourbusiness` checkout already uses. `functions/_lib/ganap.ts`'s `startGanapCheckout()` itself needed no change (it already took secret/UUID as plain parameters).
- **Webhooks merged.** `functions/api/webhooks/internal-upsell.ts` is deleted; its two branches (bill-of-service, catalog-item upsell) moved into `functions/api/webhooks/ganap.ts` as `handleBillOfService()`/`handleInternalUpsell()`, alongside the pre-existing `handleForYourBusinessSignup()`. There is now exactly one webhook URL for the whole app — `/api/webhooks/ganap` — matching the one ganap.net project. Routing inside it, in order: `metadata.kind === "bill_of_service"` → bill flow; `metadata.clientId && metadata.itemId` both present → upsell flow; neither → the original untagged `/foryourbusiness` signup shape (kept deliberately untagged so the marketing site's `functions/api/checkout.ts` didn't need a matching edit for this). Each branch keeps its own `external_reference` idempotency check, unchanged from before the merge.
- **No change needed in the marketing site repo** — its `/api/checkout` already posts to the surviving `GANAP_SECRET`/`GANAP_PROJECT_UUID` pair and its metadata shape (no `kind`, no `clientId`/`itemId`) already falls into the correct default branch.

**Operator action required (not code — dashboard/env-var steps):**
1. In the ganap.net dashboard, retire the `alta_internal_upsell` project (or just stop using it — nothing in this app calls it anymore).
2. Confirm the ONE remaining ganap.net project's webhook URL is `https://account.altasme.com/api/webhooks/ganap` (it already should be, per the marketing site CLAUDE.md's earlier correction).
3. In Cloudflare Pages, both the `clienthub` project's and the marketing site (`altaventureswebsite`) project's `GANAP_SECRET`/`GANAP_PROJECT_UUID` env vars must hold that *same* project's credentials — they're two separate Cloudflare Pages projects, so this is two separate dashboard edits to the same values, not one shared setting.
4. `GANAP_INTERNAL_UPSELL_SECRET`/`GANAP_INTERNAL_UPSELL_PROJECT_UUID` can be deleted from `clienthub`'s Cloudflare Pages env vars — nothing reads them anymore (leaving them set is harmless, just dead).

**How this was tested:** `npm run build`, `npx tsc -p functions/tsconfig.json --noEmit`, and `npm run lint` all passed clean after the merge. Then a local `wrangler pages dev` + local D1 (schema applied fresh, seeded with a staff user, a client, and a pending bill) against the merged `/api/webhooks/ganap` handler, signing each payload with a shared test secret exactly like ganap.net would: a `bill_of_service`-tagged payload correctly flipped the seeded bill to `paid` and inserted a `payments` row with `source = 'bill_of_service'`; a `clientId`+`itemId`-tagged payload correctly inserted an active `subscriptions` row (`item_id = 'starter'`) and a `payments` row with `source = 'internal_upsell'`; an untagged payload with a `customer.email` correctly created a brand-new `clients` row, a `projects` row at `stage = 'payment_received'`, and a `payments` row with the schema's default `source = 'foryourbusiness_299'`. Re-sent the bill payload a second time with the same `externalReference` and confirmed the idempotency check held (payment count stayed at 1, no duplicate). A payload signed with the wrong secret correctly got a `401`. All scaffolding (`wrangler.toml`, `.dev.vars`, `.wrangler/`) deleted afterward, nothing committed.

---

## 18. Manual payment reconciliation via ganap's Status & Retry API [2026-09-09]

The switch to the live ganap.net project (§17) came with a documented reconciliation escape hatch this ecosystem didn't have before: `POST https://convex-top-api.ganap.net/v1/transactions/status` (same HMAC-SHA256-hex signing as `/v1/checkout`) answers "did this reference number actually get paid?" and reports whether ganap's own webhook delivery attempt succeeded — independent of waiting for that webhook to land. Built as a manual "Check Payment Status" action for Bill of Service specifically (the newest, most staff-driven flow, and the one most likely to have someone staring at a `pending` bill wondering if the client actually paid); the underlying pieces are written to be reusable for the other two flows later if that's ever wanted.

**`functions/_lib/ganap.ts`** gained `checkGanapTransactionStatus(secret, projectUuid, referenceNumber)` — signs and posts the status request, normalizes ganap's response (`status`, `paid`, `amount`, `currency`, `customer`, `metadata`, and a `webhook: { delivered, status, lastResponse }` diagnostic block) or a typed error (`404` for an unrecognized reference, `502` for a network/shape failure).

**`functions/api/webhooks/ganap.ts`** was refactored to expose its dispatch core as `applyPaidGanapTransaction(db, env, payload, rawBody)` — the exact same function the real webhook's `onRequestPost` calls after verifying the signature, now also exported so a reconciliation caller can apply the identical DB mutations without a second, drifting copy of the bill/upsell/signup branching logic. `Env` and `GanapWebhookPayload` are exported too, so callers outside this file share the same types rather than redeclaring them.

**New: `functions/api/public/bill/[token]/reconcile.ts`** (`POST`, no auth — same token-gated posture as the sibling public bill endpoints). Looks up the bill by token:
- Already `paid` → short-circuits with `{ reconciled: false, billStatus: "paid" }`, no ganap call needed.
- No `last_checkout_reference` recorded yet → `400`, nothing to check.
- Otherwise calls `checkGanapTransactionStatus`; if ganap says `paid: true`, builds a `GanapWebhookPayload` from the status response and calls `applyPaidGanapTransaction` — settling the bill through the exact same code path a real webhook delivery would have used. If not paid, returns ganap's own status plus the webhook diagnostic block (`delivered`/`lastResponse`) so staff can see *why* it's stuck (e.g. "webhook.status: FAILED, lastResponse: 502 Bad Gateway" points at this app being briefly unreachable, not at the payment itself failing).

**New column: `bills.last_checkout_reference`** (nullable `TEXT`, plain `ALTER TABLE ADD COLUMN` — safe, unlike the `payments.source` CHECK-constraint migration in §16, since this has no CHECK/FK/DEFAULT to worry about). ganap's Status API requires a `referenceNumber`, which was previously never persisted anywhere server-side — only returned to the browser at checkout time as part of the redirect. `functions/api/public/bill/[token]/checkout.ts` now writes it back onto the bill row immediately after a successful `startGanapCheckout()` call; a retried checkout simply overwrites it, since only the latest attempt is worth reconciling.

**REQUIRED MIGRATION for the live database:**
```sql
ALTER TABLE bills ADD COLUMN last_checkout_reference TEXT;
```

**ClientKeeper side** (see its CLAUDE.md for the matching entry): `BillDetailPage.tsx` gained a "Check Payment Status" button, shown only while a bill is `pending`, next to the existing "Copy Link"/"View as Client" actions. `src/lib/api.ts`'s `reconcileBillPayment(token)` calls `https://account.altasme.com/api/public/bill/:token/reconcile` directly (cross-origin, no cookies) rather than through `apiFetch()`, since ClientKeeper deliberately holds no ganap.net credentials of its own (§0's isolation goal) — the actual status check can only happen where those credentials live.

**How this was tested:** `npm run build`/`lint`/`tsc --noEmit` clean in both repos. Locally, against `wrangler pages dev` + a fresh local D1 (schema plus the new column, seeded with a pending bill carrying a fake `last_checkout_reference`, a pending bill with none, and an already-paid bill): confirmed the "nothing to check" `400` on the no-reference bill, the "already paid" short-circuit on the paid bill (no network call attempted), and a `404` on an unknown token. The actual `checkGanapTransactionStatus` network call to `convex-top-api.ganap.net` can't be exercised from this sandbox (its egress proxy blocks that host outright, the same limitation hit on every other real ganap integration in this project) — it correctly surfaced the connection failure as a graceful `502` rather than crashing, which is the one thing testable here about that path. The paid-settlement branch (`applyPaidGanapTransaction` actually marking a bill paid) reuses code already proven correct in §17's webhook tests, and `tsc --noEmit` validated the status-response-to-webhook-payload field mapping is type-correct. **The one gap this sandbox can't close: a live reconciliation against a real stuck payment** — worth trying once, deliberately, against a real ₱1 test bill left unpaid past its webhook window, the next time the operator is testing live payments anyway.

---

## 19. Payment flow audit, ganap minimum amount, and branding [2026-09-10]

Audited the payment flow end to end (marketing site checkout through this app's webhook and account creation) at the operator's request, to prepare for commercial production use. Full writeup lives in the marketing site's CLAUDE.md section 20. What changed here specifically:

**Added a ganap.net minimum transaction amount check.** The operator's own live 1 peso test surfaced a real gap: ganap.net enforces a 200 peso minimum, and nothing in this app checked for it. Every Pricing catalog item (`functions/_lib/pricing.ts`) is already safely above that floor (lowest is 299/500 pesos), so plans and add-ons were never at risk. Bill of Service was the actual exposure, since staff can type any positive whole peso total. `functions/api/public/bill/[token]/checkout.ts` now rejects a sub-200 bill with a clear error before ever calling ganap, as a safety net for anything created before ClientKeeper's own creation-time check existed (see its CLAUDE.md for that half).

**Account creation audited, no bugs found.** Walked `auth-start.ts`, `auth-callback.ts`, `accountBridge.ts`, and `session.ts` end to end. All correct: idempotent client linking, case-insensitive email match, a properly signed and flagged session cookie (HttpOnly, Secure, SameSite=Lax, real expiry). One real open question, not fixable from here: `functions/api/webhooks/workos.ts`'s exact signature header name was reasoned from `workos-node`'s source, never confirmed against a real delivery, since workos.com is unreachable from this sandbox. This only affects the secondary invitation.accepted backstop, not the primary OAuth redirect path account creation actually runs on day to day.

**Branding: this app had none until now.** No logo, no favicon, anywhere. Added `public/images/brand/altaventures-logo.png` (copied from the marketing site's own asset) and `public/favicon.png`, wired into:
- `index.html`'s `<link rel="icon">`.
- `Layout.tsx`'s header (the shell every authenticated page uses): logo plus a small "Client Hub" label, replacing the old plain text eyebrow.
- `BillPage.tsx` (the public, unauthenticated bill of service page): the top eyebrow is now the real logo image instead of a text label, since this is the one page in this app a client with no account ever sees.

**Two things the operator still needs to confirm, not verifiable from this environment:**
- That the `bills.last_checkout_reference` column (section 18) and the relaxed `payments.source` CHECK constraint (section 16 to 17) were actually applied to the live database.
- That both Cloudflare Pages projects (`altaventureswebsite` and `clienthub`) currently hold the same live `GANAP_SECRET`/`GANAP_PROJECT_UUID` pair.

**How this was tested:** `npm run build`, `npx tsc -p functions/tsconfig.json --noEmit`, and `npm run lint` all passed clean. The logo rendering was checked visually (a standalone screenshot at the exact heights used in each surface) rather than through a full authenticated flow, since most of this app's pages sit behind WorkOS login this sandbox cannot complete.

---

## 20. Starter Plan price raised from ₱299 to ₱499 [2026-09-11]

Companion to the marketing site's CLAUDE.md §21: the operator raised the /foryourbusiness offer's price from ₱299 to ₱499. Since the auto-assigned Starter Plan subscription (created on signup by this app's own webhook) records that same real-world purchase, its recorded amount had to move with it, or a client's Account page would show ₱299 for a plan they actually paid ₱499 for.

**Changed:**
- `functions/_lib/pricing.ts`: the `starter` catalog entry's `chargeNowPhp` is now 499.
- `src/content/pricing.ts`: the Pricing page's own Starter card, `priceLabel` and `chargeNowPhp` both updated to match.
- `functions/api/webhooks/ganap.ts`: the comments describing current routing/behavior and the Starter Plan assignment were updated to ₱499. The illustrative example payload in the header comment (`"amount": 299`) was updated to 499 as well.
- `functions/api/client/checkout-upsell.ts` and `functions/api/public/bill/[token]/checkout.ts`: header comments describing which checkout shares the consolidated ganap.net project were updated to ₱499.

**Deliberately left unchanged, same reasoning as the marketing site's own note (CLAUDE.md §21 there):**
- The historical narrative at the top of `functions/api/webhooks/ganap.ts` describing the pre-consolidation two-project split ("this file for the /foryourbusiness ₱299 project") is a real historical fact about what existed before September 9, and changing the number would misrepresent that history.
- Every `console.error("ganap webhook (foryourbusiness_299): ...")` log tag, and the `payments.source` CHECK constraint's `'foryourbusiness_299'` enum value in `d1/schema.sql`. These are internal identifiers, not price statements, nothing displays them to anyone, and renaming the D1 enum value would require the same CHECK-constraint table rebuild documented in §16, for a change that carries no functional or customer-facing benefit.

**Also updated in `clientkeeper`** (a separate repo, see its own CLAUDE.md): its own copy of the Starter Plan catalog entry and the staff-facing "Set Plan" override dropdown label.

**How this was tested:** `npm run build`, `npx tsc -p functions/tsconfig.json --noEmit`, and `npm run lint` all passed clean. Grepped the whole repo for "299" before and after to confirm every remaining occurrence is one of the two deliberate exceptions above.

---

## 21. Starter Plan price reverted from ₱499 back to ₱299 [2026-09-16]

Companion to the marketing site's CLAUDE.md §23: the operator reverted the /foryourbusiness offer's price back to ₱299, five days after the §20 raise. Same reasoning as §20 in reverse — the auto-assigned Starter Plan subscription records the same real-world purchase, so its recorded amount had to move back with it.

**Changed:**
- `functions/_lib/pricing.ts`: the `starter` catalog entry's `chargeNowPhp` is 299 again.
- `src/content/pricing.ts`: the Pricing page's Starter card `priceLabel`/`chargeNowPhp` reverted to match.
- `functions/api/webhooks/ganap.ts`: the routing/behavior and Starter Plan assignment comments reverted to ₱299; the illustrative example payload's `"amount"` is 299 again; the §20 history note ("₱499, raised from ₱299 on 2026-09-11") now reads "₱299, raised to ₱499 on 2026-09-11, reverted back to ₱299 on 2026-09-16" so the full history stays visible in the code.
- `functions/api/client/checkout-upsell.ts` and `functions/api/public/bill/[token]/checkout.ts`: header comments reverted to ₱299.

**Deliberately left unchanged, same as §20:** the pre-consolidation historical narrative in `functions/api/webhooks/ganap.ts`, the `console.error("ganap webhook (foryourbusiness_299): ...")` log tags, and the `payments.source` CHECK constraint's `'foryourbusiness_299'` enum value. None of these were ever renamed during the §20 raise, so none needed to change back.

**Also reverted in `clientkeeper`** (a separate repo, see its own CLAUDE.md): its own copy of the Starter Plan catalog entry and the "Set Plan" override dropdown label.

**How this was tested:** `npm run build`, `npx tsc -p functions/tsconfig.json --noEmit`, and `npm run lint` all passed clean. Grepped the whole repo for "499" afterward: the only remaining hit is the deliberate historical narrative in `functions/api/webhooks/ganap.ts` describing both the raise and the revert.

---

## 22. Shared schema: `clients.domain_expires_at` / `clients.plan_renewal_date` [2026-09-16]

Two new nullable columns added to `d1/schema.sql`'s `clients` table, driven entirely by a ClientKeeper feature (that repo's CLAUDE.md §19 documents the endpoints/UI) — landing here because this is the canonical copy of the shared schema (§0's "clienthub owns the account-creation bridge, the first writer of this data" convention).

**What they're for:** staff-typed record-keeping, not derived from any billing logic. `subscriptions.next_renewal_date` already exists and is auto-computed by `set-plan.ts`'s `addInterval()` math whenever a plan subscription row exists — but that only covers plans with a real `renewalPhp`, and doesn't track a domain's actual registrar expiration at all. These two columns let staff record both dates directly for any client, independent of subscription state, and correct them to match reality (a domain renewed early, a plan comped at a different cadence than the catalog assumes) without resetting the client's whole plan history through "Set Plan".

**This is a genuine schema migration, not just an edit to `d1/schema.sql`**, same caveat as `clients.welcome_dismissed_at` (§9) and the `payments.source` CHECK constraint (§16): that file's `CREATE TABLE IF NOT EXISTS` is a no-op against the already-created live `clients` table. Run against the real database before deploying ClientKeeper's change:

```sql
ALTER TABLE clients ADD COLUMN domain_expires_at TEXT;
ALTER TABLE clients ADD COLUMN plan_renewal_date TEXT;
```

Confirmed via a local `wrangler d1 execute ... --local` that a fresh `CREATE TABLE IF NOT EXISTS` picks up both columns correctly for a brand-new database; only an *existing* database needs the manual `ALTER TABLE` pair above.

No column here is read or written by this app (`clienthub`) — `GET /api/client/me` and `AccountPage.tsx` don't expose either field to the client. They exist purely for ClientKeeper's staff-facing Client Detail page.

---

## 23. Correction: `domain_expires_at` renamed to `domain_registered_at` [2026-09-16]

§22 above was written with the wrong field: the operator clarified immediately afterward that staff input the domain's **registration** date, and expiration is always registration + 1 year, computed on demand rather than stored as its own column (so it can never drift from the registration date if that's later corrected).

**Correction to this section's own earlier claim: the §22 migration WAS already run against the live database** before the code-level rename happened — the operator applied `ALTER TABLE clients ADD COLUMN domain_expires_at TEXT; ALTER TABLE clients ADD COLUMN plan_renewal_date TEXT;` successfully, then hit `duplicate column name: plan_renewal_date` when attempting the corrected pair below as a second statement, confirming `plan_renewal_date` (and, if the two ALTER TABLE statements were applied as one transaction, likely `domain_registered_at` too) were rolled back or already present. Live state as of 2026-09-16: `domain_expires_at` and `plan_renewal_date` exist; `domain_registered_at` may or may not, depending on whether the corrected pair partially applied before failing.

**To finish the migration**, run only the one column this correction actually needs, checking first if unsure:

```sql
-- If domain_registered_at doesn't exist yet, this adds it:
ALTER TABLE clients ADD COLUMN domain_registered_at TEXT;
```

If that also errors as a duplicate column, `domain_registered_at` already exists and no further action is needed. `plan_renewal_date` needs no action either way, it was already correct in §22.

**`domain_expires_at` is now a harmless, permanently unused orphan column** — no code anywhere reads or writes it (ClientKeeper's rename removed every reference). It can be dropped for cleanliness whenever convenient:

```sql
ALTER TABLE clients DROP COLUMN domain_expires_at;
```

...but there's no urgency; it holds no data of consequence (nothing ever wrote to it before the rename) and its presence breaks nothing. See clientkeeper's CLAUDE.md §20 for the full feature (the reminder email that computes expiration at send time).

---

## 24. Proposal Generator & Custom Questionnaire Builder: schema addition, this repo untouched otherwise [2026-10-15]

A new feature (full spec: "CLAUDEproposalquestionnaire.md," the operator's request) adds e-signature proposals and custom questionnaires to the client lifecycle. This repo's role is schema-only — it owns the canonical shared `d1/schema.sql` (§0's "clienthub is the first writer, schema lives here" convention), but holds none of this feature's actual code. See clientkeeper's CLAUDE.md §23 and altaventureswebsite's CLAUDE.md §59 for the real implementation and the architecture reasoning behind that split.

**Why the public pages live in altaventureswebsite, not here.** The spec's own explicit requirement was public URLs at the literal `https://www.altasme.com/proposal/{client}` and `/questions/{client}` domain — not `account.altasme.com` (this repo) and not `clientkeeper.altasme.com` (ClientKeeper, which is "zero public endpoints" by design, per its own CLAUDE.md). The operator was asked directly where these pages should live and confirmed the literal marketing-site domain ("to keep things simple"), so altaventureswebsite — previously a fully static, database-free repo — gained its first-ever D1 binding and a small set of public Cloudflare Pages Functions to serve and process these pages. This repo's involvement is limited to the schema those Functions and ClientKeeper's admin endpoints both read/write.

**New tables added to `d1/schema.sql`**, in dependency order: `questionnaires`, `questionnaire_versions`, `questionnaire_questions` (with a nullable `version_id` — `NULL` rows are the live, freely-editable draft question set; non-`NULL` rows are immutable snapshots frozen at publish time), `proposals`, `proposal_versions`, `proposal_signatures`, `questionnaire_responses`, `questionnaire_answers`. All FK columns indexed. Full column-level detail and the draft/version-split rationale are documented inline in the schema file itself and in clientkeeper's CLAUDE.md §23 (which owns the actual read/write logic).

**This is a genuine schema migration against the live, already-deployed shared database**, same standing caveat as every prior schema change in this file (§9, §16, §22, §23): `CREATE TABLE IF NOT EXISTS` only helps a fresh install. Since every new table here is brand new (no existing table gained a column), the live migration is a straightforward "run these `CREATE TABLE`/`CREATE INDEX` statements once" rather than an `ALTER TABLE` against existing data — copy the full "Proposals & Questionnaires" block from `d1/schema.sql` into the D1 Console (or `wrangler d1 execute ... --remote --file=...`) before either ClientKeeper's new endpoints or altaventureswebsite's new public Functions are relied on in production.

**How this was tested:** verified locally only — two separate `wrangler pages dev` processes (one for clientkeeper, one for altaventureswebsite), both pointed at an identical local D1 `--persist-to` directory via matching `database_name`/`database_id` in each repo's own temporary, gitignored `wrangler.toml` (deleted after the session, same convention as every prior cross-repo local-D1 test in this project's history, e.g. §12/§13 in clientkeeper's own file). Confirmed the fresh `CREATE TABLE` statements apply cleanly together with the rest of the existing schema and that both apps can read/write the new tables against the one shared local instance. No real Cloudflare/live-database access exists from this session — the live migration above has not been run against the real database.

---

## 25. Proposal Generator: proposals can now target a prospect (`leads` row), no client record required [2026-10-15]

Per the operator's direct follow-up request ("Can we make another Proposal generator that doesnt need a client to be generated?"), confirmed via a clarifying question with two concrete options before building: the existing proposal feature now supports sending a proposal to a prospect who isn't a client yet, rather than a second, separate proposal tool. This repo's role in that change is, again, schema-only — see clientkeeper's CLAUDE.md §25 and altaventureswebsite's CLAUDE.md §62 for the actual read/write logic and the public-page side.

**`proposals.client_id` is now nullable; a sibling `lead_id TEXT REFERENCES leads(id)` was added.** This reuses the existing `leads` table (§2's pre-payment lead records) rather than inventing a parallel "prospect name" field directly on `proposals` — a lead already carries exactly the contact fields (`full_name`, `business_name`, `email`, `phone`, `source`, `status`) a prospect proposal needs, and the existing Leads page in ClientKeeper is the natural place to reach it from. Application code (ClientKeeper's creation endpoints) enforces that exactly one of `client_id`/`lead_id` is set on any given proposal; no DB-level `CHECK` was added for this, since SQLite can't add one to an existing column without a table rebuild and the app-level check is sufficient for a single-operator admin tool (same risk tolerance already accepted elsewhere in this schema, e.g. bill-number sequencing).

**A questionnaire still can't be linked to a lead-backed proposal.** `questionnaires.client_id` stays `NOT NULL` — making that nullable too wasn't part of this request, and doing it speculatively would have widened the scope beyond what was asked. A proposal with no `client_id` simply can't offer "send to questionnaire after signing" until it's converted to a real client (ClientKeeper's editor hides that option entirely in that case, rather than offering a control that would 400 on save).

**Not a migration against live data — this table has never actually been created in the real database.** Per §24's own "not run against the live database yet" note (also flagged independently in altaventureswebsite's CLAUDE.md §59.5), the original `d1/schema.sql` Proposals & Questionnaires block was still sitting unrun in production as of this change. That means this edit is a clean, pre-launch revision to the table's shape, not an `ALTER TABLE`/rebuild against existing rows — the usual "SQLite can't drop a NOT NULL via ALTER TABLE, this needs a full table rebuild" caution (§16's own hard-won lesson on `payments.source`) simply doesn't apply here, since there's nothing live to preserve. The `CREATE TABLE IF NOT EXISTS proposals` block is just correct as written from here on; the operator still only needs to run it once, in full, the first time this feature's D1 binding actually goes live (unchanged from §24's own instruction).

**How this was tested:** verified locally only, same standing limitation as every prior round touching this feature (§24) — this session has no real Cloudflare/D1 access. Confirmed via a local `wrangler d1 execute ... --local --file=./d1/schema.sql` that the revised `CREATE TABLE IF NOT EXISTS proposals` (now `client_id` nullable, `lead_id` added) applies cleanly against a fresh local database alongside the rest of the schema, and that inserting a row with `client_id = NULL, lead_id = <a real leads.id>` succeeds (the FK to `leads` resolves correctly) while a row with both `client_id` and `lead_id` NULL also inserts without error at the DB layer, confirming the "exactly one" rule is correctly left to application code, not the database, as designed. See clientkeeper's CLAUDE.md §25 for the full end-to-end test across both repos (creating a lead-backed proposal, publishing it, and signing it via altaventureswebsite's public page).

---

## 26. Proposal Generator: a proposal with no lead or client at all ("standalone") now auto-creates a real client on signing [2026-10-16]

Per the operator's direct follow-up request ("We should be able to create a proposal even outside of a lead or client. Then when the client signs it then it creates a client profile"), confirmed via two clarifying questions before building (where does the required client contact info come from; does this change lead-backed-proposal behavior too): staff can now create a proposal with no parent record whatsoever, and the public signing act itself creates a real `clients` row from info staff entered at creation time. This repo's role is, again, schema-only — see clientkeeper's CLAUDE.md §26 and altaventureswebsite's CLAUDE.md §63 for the actual read/write logic and the public-page side.

**`proposals` gained four nullable columns**: `prospect_full_name`, `prospect_business_name`, `prospect_email`, `prospect_phone`. These are populated ONLY for a standalone proposal (`client_id IS NULL AND lead_id IS NULL`) — a lead-backed or client-backed proposal leaves all four `NULL`, unchanged from before this round. Per the operator's own confirmed decision, this info is entered by staff once, at creation time, and is never edited afterward (no `PATCH` support exists for these columns) — it exists purely so the public sign endpoint has something to create a client from, since the `clients` table requires `email`/`full_name`/`business_name` and a standalone proposal has no lead or client row to read those from otherwise.

**Scoped deliberately to the standalone case only, per the operator's second confirmed decision.** An already-lead-backed proposal's signing behavior is completely unchanged by this round: it still just flips to `signed`, with no client auto-created and the lead's own `status` untouched — staff still convert a lead to a client manually, exactly as before. Making that case also auto-create a client was considered and explicitly ruled out by the operator's own choice ("Standalone proposals only").

**Not a migration against live data, same standing note as §24/§25.** The Proposals & Questionnaires block has still never been run against the live database, so this is a clean, pre-launch revision to the table's shape (editing the `CREATE TABLE IF NOT EXISTS` block directly), not an `ALTER TABLE` against existing rows.

---

## 27. Proposal Generator: six `payment_*` columns for a configurable post-signing payment request [2026-10-29]

Per the operator's direct feature request ("Improvement to the proposal generator... After submitting it should lead them to a next page where the payment method shows"), the client-facing public proposal page now shows a real payment-request screen immediately after signing, with the amount and payment details configured per-proposal by staff in ClientKeeper. This repo's role is again schema-only — see clientkeeper's CLAUDE.md §27 for the editor UI that writes these fields and altaventureswebsite's CLAUDE.md §67 for the public-page read/write logic and the client-side PDF email-copy feature built in the same round.

**`proposals` gained six more columns**, added to the same `CREATE TABLE IF NOT EXISTS` block §24-26 already edited directly (still never run against the live database, so still a clean pre-launch revision, not an `ALTER TABLE`):
- `payment_enabled INTEGER NOT NULL DEFAULT 1` — staff can turn the whole step off per proposal.
- `payment_amount_label TEXT NOT NULL DEFAULT ''` — always proposal-specific, no sensible default; clientkeeper's publish endpoint blocks publishing with this blank while `payment_enabled` is on.
- `payment_gcash_number TEXT NOT NULL DEFAULT '09212836683'`, `payment_gcash_account_name TEXT NOT NULL DEFAULT 'Van Da Vinci Amaranto'`, `payment_bank_note TEXT NOT NULL DEFAULT 'Bank transfer available upon request.'` — Altaventures' own real, current payment details, so a brand-new proposal is usable without staff re-typing them every time.
- `payment_marked_paid_at TEXT` — set by the public page's "Done Paying" button. **This is the client's own unverified claim, not a confirmed payment** — there is no payment gateway anywhere in this flow, the same manual-GCash/bank-transfer-plus-screenshot reality already documented across this ecosystem's other payment surfaces. It's cleared on republish of an already-signed proposal (clientkeeper's `publish.ts`), matching the existing reasoning for why a content revision already forces a fresh signature: a stale "I paid" claim against terms that just changed isn't meaningful.

**Non-versioned, operational fields — deliberately not tied to `content_html`'s version/re-signature cycle.** Every other contractual field on `proposals` (title, content) requires a full republish + fresh client signature to change. The six payment fields are different: they're operational details (the correct GCash number, a corrected amount typo) that staff can fix after a proposal is already signed, with the fix taking effect immediately on the next page load — no republish, no invalidating the client's existing acceptance. This is a deliberate asymmetry, not an oversight: a wrong GCash number is an operational bug to fix instantly, not a material change to the deal that should require a fresh signature.

**How this was tested:** verified locally only, same standing limitation as §24/§25 — this session has no real Cloudflare/D1 access. Two separate `wrangler pages dev` processes (clientkeeper and altaventureswebsite), both pointed at one identical local D1 `--persist-to` directory via matching `database_name`/`database_id` in each repo's own temporary, gitignored `wrangler.toml` (deleted after the session). Confirmed via a local `wrangler d1 execute ... --local --file=./d1/schema.sql` that the revised `CREATE TABLE IF NOT EXISTS proposals` applies cleanly, then ran the full cross-repo scenario end to end: created a standalone proposal via clientkeeper's new endpoint, published it, signed it via altaventureswebsite's public page, and confirmed a real `clients` row was created from the stored `prospect_*` fields with the proposal's `client_id` correctly updated to point at it. Also confirmed the case-insensitive dedup-by-email path (signing a second standalone proposal for the same prospect email links to the SAME client rather than creating a duplicate, matching the existing ganap.net webhook's own idempotent-by-email linking pattern in `functions/api/webhooks/ganap.ts`) and confirmed a lead-backed proposal's signing leaves `client_id` NULL and the lead's `status` untouched, exactly as scoped. See clientkeeper's CLAUDE.md §26 for the full test writeup including the frontend verification.

**Follow-up [2026-10-29, same day]: a real production 500, directly caused by this section's own flagged open item.** The operator reported "Request failed: 500 after creating proposal" in the live ClientKeeper app. Root cause: this round's six `payment_*` columns were added to the `CREATE TABLE IF NOT EXISTS proposals` block only — correct for a brand-new database, but the live `proposals` table already existed in production from before this round, so `CREATE TABLE IF NOT EXISTS` was a no-op against it and the six columns were never actually added. Creating a standalone proposal still succeeds (`functions/api/app/proposals/index.ts`'s `INSERT` uses an explicit column list that never references the new columns), but the very next request — loading the proposal in the editor, via `GET /api/app/proposals/:id` — calls `loadProposal()`, whose `SELECT` references all six `payment_*` columns unconditionally, so it throws `no such column: payment_enabled` against the un-migrated live table and the Function returns an uncaught 500. This is exactly the gap this section's own "known open item" already named; it just hadn't been hit yet.

**The fix is the migration above, now also written as a copy-pasteable block directly in `d1/schema.sql`** (right after the `proposals` table's indexes), not just described in prose here — six `ALTER TABLE proposals ADD COLUMN ...` statements, one per field, matching the `CREATE TABLE`'s own column definitions and defaults exactly. Deliberately not worked around with a defensive code fallback in clientkeeper's `loadProposal()` (a try/catch that re-queries without the new columns): the real fix is one six-line migration against a database every other part of this round's work already assumes has these columns (the `UPDATE` in the same file's `PATCH` handler references them too, and a SELECT-only fallback wouldn't make PATCH work either), so papering over the gap with fallback logic would just be deferred work, not resolved work. **The operator needs to run the six `ALTER TABLE` statements in `d1/schema.sql` (via the Cloudflare dashboard's D1 Console, or `wrangler d1 execute <database-name> --remote --file=./d1/schema.sql` to reapply the whole file, which is safe since every other statement in it is already `IF NOT EXISTS`/idempotent) before creating or opening any proposal in production again.**

---

## 28. Service Agreement Generator: a direct clone of the Proposal Generator, new tables, this repo untouched otherwise [2026-10-30]

Per the operator's direct request ("Can you like clone the proposal generator and create a service agreement generator?"), confirmed via two clarifying questions before building (should this replace `/WSA-free`/`/WSA-pro`, or be a new separate capability; should it carry the same post-signing payment-request step the Proposal Generator now has): a new, parallel e-signature system for staff-authored, binding service agreements, distinct from both the Proposal Generator (a sales pitch, not a contract) and the two fixed `/WSA-free`/`/WSA-pro` documents (§17/§57, which stay exactly as they are). The operator's two confirmed decisions: this is a genuinely new, separate capability (not a replacement), and signature-only, no payment step. This repo's role is, again, schema-only — see clientkeeper's CLAUDE.md §29 and altaventureswebsite's CLAUDE.md §72 for the actual read/write logic and the public-page side.

**Three new tables, `service_agreements`/`service_agreement_versions`/`service_agreement_signatures`, mirroring `proposals`/`proposal_versions`/`proposal_signatures` almost exactly** — same draft-buffer/immutable-version split, same e-signature + audit evidence shape, same "standalone" mechanics (`client_id`/`lead_id` both nullable, four `prospect_*` columns populated only when both are NULL, read by the public sign endpoint to auto-create a real `clients` row the moment a standalone agreement is signed, same case-insensitive dedup-by-email linking as the proposal generator's own identical logic). Two deliberate differences, both the operator's own confirmed decisions: **no `payment_*` columns at all** (this is signature-only, unlike `proposals`' six payment-request fields from §27), and **no `questionnaire_id`** (sending a signer to an intake questionnaire after accepting is a sales-funnel concept that belongs to the proposal that precedes a contract, not the contract itself — can be added later if a real need for it shows up, not built speculatively here).

**A deliberately separate set of tables, not a `document_type` column on `proposals`.** Reasoning documented directly in the schema file's own comment: mixing a sales pitch and a binding contract into one table would make every future proposal-only or agreement-only feature (the payment-request fields being the clearest example already in hand) need a conditional check on which kind of row it is. Two clean, independently-evolvable tables cost little extra and avoid that coupling entirely — the same reasoning this repo already applies to keeping `proposals` and `questionnaires` as separate tables rather than one polymorphic "documents" table.

**A genuinely new table, never previously created anywhere — a clean `CREATE TABLE IF NOT EXISTS`, not a migration against existing data.** Unlike `proposals` (which already exists live in production, per §26's own follow-up 500 and its fix), `service_agreements` has no live counterpart to migrate. The operator still needs to run the full new block (three `CREATE TABLE` + three `CREATE INDEX` statements) against the live database once, the same "run this once, in full, the first time this feature's D1 binding actually goes live" instruction already given for every brand-new table in this file's history.

**How this was tested:** verified locally only, same standing limitation as every prior round touching this schema — this session has no real Cloudflare/D1 access. Two separate `wrangler pages dev` processes (clientkeeper and altaventureswebsite), both pointed at one identical local D1 `--persist-to` directory via matching `database_name`/`database_id` in each repo's own temporary, gitignored `wrangler.toml` (deleted after the session). Confirmed via a local `wrangler d1 execute ... --local --file=./d1/schema.sql` that the new tables apply cleanly alongside the rest of the schema (zero errors across all statements in the file), then ran the full cross-repo scenario end to end: created a standalone service agreement via clientkeeper's new endpoint, published it, signed it via altaventureswebsite's new public page (a real drawn signature, not a stub), and confirmed via a direct D1 query that a real `clients` row was created from the stored `prospect_*` fields with the agreement's own `client_id` correctly updated to point at it, and that a `client_activity` row was written. Also confirmed: a client-nested and a lead-nested agreement both create and list correctly; publishing with blank content correctly 400s; revoking correctly flips the public page to a 410 and a second revoke correctly 409s; signing twice correctly 409s on the second attempt; and the "email me a copy" checkbox on the public page produces a genuine PDF (reusing the proposal generator's own `generateSignedProposalPdfBase64()` helper, confirmed via its captured network request starting with a real `%PDF-1.3` header) and reaches the real Resend API (confirmed via a deliberate fake API key correctly producing a graceful "we couldn't email that" failure state rather than a validation error, the signature itself already recorded regardless). See clientkeeper's CLAUDE.md §29 for the full test writeup including the frontend/editor-page verification across both desktop and mobile widths.

**Known open items:** the new tables still need their one-time production D1 deploy, same standing requirement as every brand-new table in this file's history; and, same as `proposals`/`questionnaires`, no automated sync exists between this canonical schema and either consuming repo, so a future column addition here needs the same manual two-repo update this round itself required.

---

## 29. Service Agreement Generator corrected: `client_id` is required, no lead or standalone path [2026-10-31]

Per the operator's direct correction ("Service agreements are actually and must be linked to specific CLIENTS"), §28's schema was wrong to copy the Proposal Generator's lead/standalone flexibility onto a binding legal contract. A service agreement is signed with someone who is already a real, onboarded client — never a bare lead, never a prospect with no client record. See clientkeeper's CLAUDE.md §30 and altaventureswebsite's CLAUDE.md §73 for the corresponding application-layer changes.

**`service_agreements.client_id` is now `NOT NULL`; `lead_id` and the four `prospect_*` columns are gone entirely.** Since this table has never been deployed to production (§28's own note), this is a clean rewrite of the `CREATE TABLE` block, not an `ALTER TABLE`/migration against live data — no `DROP COLUMN` footgun, no data to preserve. `idx_service_agreements_lead_id` was removed along with the column it indexed.

**How this was tested:** verified locally only, same standing limitation as every prior round touching this schema. Applied the corrected `CREATE TABLE IF NOT EXISTS service_agreements` against a fresh local D1 instance and confirmed: inserting a row with a real `client_id` succeeds; inserting a row with `client_id = NULL` correctly fails the `NOT NULL` constraint. See clientkeeper's CLAUDE.md §30.4 for the full cross-repo end-to-end re-test (create → publish → sign, now exclusively through the client-nested path).

**Known open items:** unchanged from §28 — the table still needs its one-time production D1 deploy, now with this corrected shape (so there is no live data to worry about losing by this correction).

---

## 30. Webmail module: schema only, this repo untouched otherwise [2026-11-24]

ClientKeeper gained a full staff webmail module (`/mail`: inbox/sent/drafts/starred/archive/junk/trash, threading, search, labels, attachments, signatures, several sender identities, SMTP sending with tracked retries, inbound mail through Cloudflare Email Routing). The operator confirmed it covers **Altaventures' own staff mailboxes only**, not per-client mail, so it has no `tenant_id`. The mailbox identity (`mail_accounts.id`) scopes all data, and `mail_account_access` is the explicit list of which `users` may read, and optionally send from, which mailbox. Nobody has access until granted. This repo's role is the same as for proposals and agreements: it owns the canonical schema. See clientkeeper's CLAUDE.md §32 for all the code.

**New objects in `d1/schema.sql` (webmail block at the end of the file):** `mail_accounts`, `mail_account_access`, `mail_signatures`, `mail_threads`, `mail_messages` (`UNIQUE(account_id, dedupe_key)` makes inbound processing idempotent), `mail_recipients`, `mail_drafts` (optimistic-concurrency `version`), `mail_attachments` (only R2 object keys, never bytes), `mail_labels`, `mail_message_labels`, `mail_send_jobs` (`idempotency_key UNIQUE`, `locked_until` lease), `mail_send_attempts`, `mail_events` (audit trail, with no FK on `message_id` so it survives a permanent delete), `mail_inbound_failures`, `mail_user_settings`, `mail_settings`. There is also one FTS5 virtual table, `mail_messages_fts`, for full-text search. Note that `wrangler d1 export` doesn't export virtual tables; the index can be rebuilt from `mail_messages`.

**Two new writers to this database, and neither is in this repo:** ClientKeeper's Pages Functions, plus a brand-new standalone Worker (`clientkeeper/mail-worker/`). That Worker binds the same database as `DB`, because Cloudflare's inbound `email()` handler can't be a Pages Function. clienthub and altaventureswebsite never touch these tables.

**Migration:** everything in the block is new, and every other statement in the file is `IF NOT EXISTS` / `INSERT OR IGNORE`. So re-running the whole file against the live database (`npx wrangler d1 execute <database-name> --remote --file=./d1/schema.sql`) applies the webmail tables and leaves existing tables untouched. No `ALTER TABLE` is needed this round. Run it **before** deploying the ClientKeeper webmail code. The file's own comment includes the SQL to bootstrap the first mailbox and the first access grant.

**How this was tested:** locally only, as in every round touching this schema; this session has no Cloudflare access. The full `schema.sql` applied cleanly to a fresh local D1 via `wrangler d1 execute --local --file`, including the FTS5 virtual table. ClientKeeper's `wrangler pages dev` and the mail worker's `wrangler dev` then both ran against that one local database and exercised every table end to end; see clientkeeper's CLAUDE.md §32.6.

**Known open items:** the one-time production run of the schema. As always, no automated sync exists between this file and the consuming repo.

---

## 31. Email Services: schema for client email hosting, this repo untouched otherwise [2026-11-25]

ClientKeeper gained an "Email Services" module for selling and managing email hosting for clients: plans, mailbox allowances, domains, and mailboxes created at a third-party provider (Z.com first). See clientkeeper's CLAUDE.md §34 for the code. As with proposals, agreements and webmail, this repo owns the canonical schema and nothing else changes this round.

**New objects** (the "Email Services" block at the end of `d1/schema.sql`):

| Table | Notes |
|---|---|
| `email_plans` | Seeded with Solo ₱1,500/1 mailbox/3 GB, Team ₱1,999/3/3 GB, Growth ₱4,199/10/10 GB, Business ₱5,499/15/30 GB, Enterprise ₱10,999/20/100 GB; ₱250/yr per additional mailbox. Stable slug ids so the seed is idempotent |
| `email_services` | `client_id → clients`; plan values snapshotted at assignment |
| `email_service_entitlements` | Add-on/override ledger |
| `email_domains` | Partial unique index: a domain is live on one service only |
| `email_mailboxes` | State machine + reservation in one row; partial unique indexes on live address and live primary; no password column |
| `email_provisioning_logs` | |
| `email_audit_logs` | `actor_type` staff/client/system |

**Room left for the confirmed (not yet built) webmail bridge** on `email_mailboxes`: client mailboxes will eventually be read and sent through ClientKeeper's own webmail rather than Z.com's.
- `inbound_source` (`cloudflare_email_routing` | `zcom_poll_sync`);
- the provider's own `provider_service_id` / `provider_mailbox_id` (Z.com's opaque `service_id` / `email_id`);
- a nullable `mail_account_id → mail_accounts(id)`.

**Not in this repo yet:** the client-facing "Email Management" module (Phase 5). It will read these same tables scoped by the session's `clients.id`. Client-created mailboxes go through the same entitlement engine and are logged with `actor_type = 'client'`.

**Migration:** all objects are new, so re-run the whole file (`npx wrangler d1 execute <database-name> --remote --file=./d1/schema.sql`) before deploying ClientKeeper's module. No `ALTER TABLE` is needed.

**How this was tested:** locally only.
- The full file applies cleanly to an empty SQLite (Node's `node:sqlite`) and to a local D1 under `wrangler`.
- ClientKeeper's engine test suite runs against a verbatim copy of this block, with a drift-guard test comparing the two.
- ClientKeeper's `wrangler pages dev` exercised every table end to end (clientkeeper CLAUDE.md §34.7).

## 32. Mailbox request links: one new table, this repo's app untouched [2026-11-26]

ClientKeeper's `requestMailboxByClient` (its CLAUDE.md §35) had no caller: nothing let a client actually ask for a mailbox. The operator's decision: **not** a page in this app. It works like the proposal/questionnaire links instead. Staff generate a one-time, token-gated link in ClientKeeper and send it by hand; the client opens `www.altasme.com/mailbox-request/:slug?t=...` on the marketing site, picks a name, and submits. No login, no account, no clienthub route. Only `d1/schema.sql` changed here, because it is the shared database's canonical definition.

**New table** (appended to the end of the "Email Services" block, so ClientKeeper's drift-guarded fixture carries it verbatim):

| Table | Notes |
|---|---|
| `mail_request_links` | `service_id → email_services`; `slug` + `access_token`, both UNIQUE, same design as `proposals`; `status` `open` / `used` / `revoked`; `created_by → users`; `used_at`; `used_mailbox_id` (the `email_mailboxes` row the link created; no FK, like `email_provisioning_logs.mailbox_id`) |

The link's `service_id` is the whole authorization. The marketing site's submit route checks it, and `status = 'open'`, inside the same `INSERT ... SELECT` that reserves the slot, and marks the link `used` in the same batch.

**Migration:** a brand-new table, so re-run the whole file (`npx wrangler d1 execute <database-name> --remote --file=./d1/schema.sql`), or just its three statements, before deploying ClientKeeper's request-link routes and the marketing site's `/mailbox-request` page. No `ALTER TABLE` is needed.

**How this was tested:** locally only (no live database access). The full file applied cleanly to a local D1 under `wrangler`, and ClientKeeper and the marketing site both ran against that one local database together. See clientkeeper CLAUDE.md §36 and altaventureswebsite CLAUDE.md §74.

## 33. Webmail Connect: four new tables for single sign-on from a client's own admin panel, this repo's app untouched [2026-11-27]

Forward-looking. No client admin panel uses this yet. It's the schema for "Webmail Connect": a future Altaventures-built client panel (using the new `altasme/webmail-connect` package) lets its logged-in users open the mailboxes they've been assigned inside ClientKeeper's webmail at `mail.altasme.com`, by single sign-on, with no mailbox password anywhere. ClientKeeper is the only reader and writer (its CLAUDE.md §38). Only `d1/schema.sql` changed here, because it is the shared database's canonical definition.

The identity is the **mailbox** (`mail_accounts`). A panel user is an opaque `external_user_id`, only unique within one integration, and never becomes a webmail account.

**New tables** (a new block appended after `mail_request_links`, so ClientKeeper's fixture carries it verbatim):

| Table | Notes |
|---|---|
| `mail_client_integrations` | One registered panel. `client_id → clients` (whose panel it is); `name`; `secret_hash` (SHA-256 of the API secret, which is never stored); `status` `active` / `disabled`; `created_by → users` |
| `mail_client_integration_mailboxes` | Mailboxes Altaventures staff explicitly allow an integration to grant, on top of its own client's hosted mailboxes. PK `(integration_id, mail_account_id)`. Staff-only writes |
| `mail_external_mailbox_access` | Which panel user may open which mailbox: `can_read` / `can_send` / `can_delete` / `can_manage_settings`, `is_default` (partial unique index: at most one per user), `granted_by` (free text, deliberately not verified). Unique on `(integration_id, external_user_id, mail_account_id)` |
| `mail_launch_codes` | Single-use, ~60 s codes. `code` UNIQUE (raw, 256-bit, same convention as `mail_request_links.access_token`); `status` `pending` / `used` / `expired`; `return_url` |

**The tenant boundary lives in how ClientKeeper reads these tables, not in a foreign key.** An integration can only grant a mailbox that is either one of its own client's active hosted mailboxes (`email_mailboxes` → `email_services.client_id`) or one staff attached to it. The attachment table exists because some real mailboxes, like Altaventures' own `sales@altasme.com`, have no `email_mailboxes` row and mustn't get one: that would make them eligible for the mailbox-password login (ClientKeeper §37).

**Migration:** four brand-new tables. Re-run the whole file (`npx wrangler d1 execute <database-name> --remote --file=./d1/schema.sql`), or just this block's statements, **before** deploying ClientKeeper's `/api/mail-connect/*` and `/api/app/mail-integrations/*` routes. No `ALTER TABLE` is needed.

**How this was tested:** locally only (no live database access).
- The full file applies cleanly to an empty SQLite and to a local D1 under `wrangler`.
- ClientKeeper's test suite runs against the verbatim copy and against this file directly (`EMAIL_TESTS_USE_CLIENTHUB_SCHEMA=1`).
- ClientKeeper ran end to end on this schema with the reference demo panel (clientkeeper CLAUDE.md §38.7).

---

## 34. Bill of Service: ganap.net removed, replaced with manual GCash/bank-transfer payments, milestones, and Acknowledgment Receipts [2026-12-10]

Per the operator's direct request, attaching a "Payment Portal & Acknowledgment Receipt Workflow" spec and asking to remove ganap.net from billing and build the spec's requirements instead. Confirmed via three clarifying questions before building: scope is Bill of Service only (the marketing site's `/foryourbusiness`/`/b2b` ganap checkout and this app's own `internal_upsell` catalog-purchase flow are both untouched and still use ganap); the replacement payment method is manual GCash (primary) with bank transfer on request, no new payment gateway; staff can add a milestone to a bill after it's created.

**ganap.net removed from the Bill of Service flow only.** Deleted `functions/api/public/bill/[token]/checkout.ts` and `.../reconcile.ts` outright. Deleted `handleBillOfService()` and its `metadata.kind === "bill_of_service"` branch from `functions/api/webhooks/ganap.ts` — that webhook still serves `internal_upsell` and the marketing site's `foryourbusiness_299` signup flow unchanged. `bills.last_checkout_reference`/`payment_id` stay in the schema for historical rows but nothing writes to them anymore.

**New tables: `bill_milestones`, `bill_receipts`** (full reasoning in `d1/schema.sql`'s own comments). A bill is generalized from one lump-sum payment into one or more scheduled collections — every bill gets exactly one milestone at creation (its full total), and staff can split a pending milestone into two via ClientKeeper (clientkeeper CLAUDE.md §39). `bills.status` deliberately keeps its existing CHECK constraint (`pending`/`paid`/`expired`/`cancelled`) rather than risking a live-table CHECK rebuild for a `partially_paid` value — that's a derived, computed-at-read value instead (`deriveBillStatus()` in clientkeeper's `_lib/billReceipts.ts`), never stored. A milestone marked paid always issues its Acknowledgment Receipt in the same write; a receipt is immutable once issued (every `*_snapshot` column frozen at issuance, never a live join) and a correction is void + reissue, never an in-place edit — enforced at the DB level by a partial unique index allowing at most one *issued* receipt per milestone. Deliberately not a BIR Service Invoice: this business has no confirmed BIR invoice registration/numbering anywhere in this project (even the existing `ALTAVENTURES_TIN` constant is flagged unverified), so the public page states plainly this receipt is not one, rather than fabricating a real tax document.

**Public page (`src/pages/BillPage.tsx`)**: the old "Make a Payment Now" ganap redirect button is gone, replaced by a GCash card (the operator's real account: `09212836683`, Van Da Vinci Amaranto, with a Copy Number button) stating bank transfer is available on request. A new Payment Schedule section lists every milestone with its status; a paid milestone's Acknowledgment Receipt unlocks inline (`src/components/AcknowledgmentReceipt.tsx`) with the spec's own exact locked-state copy beforehand, and Download PDF / Download PNG / Send via Email once unlocked. Two new public, token-gated endpoints: `GET .../receipts/[receiptId]` (double-matches the receipt id against the bill's own token, so a receipt id alone can't be probed against the wrong bill's link) and `POST .../receipts/[receiptId]/email` (self-service send).

**PDF/PNG generation is entirely client-side** (`src/lib/receiptPdf.ts`) — Cloudflare Pages Functions have no Node/Chromium to render HTML server-side. Deliberately bypasses jsPDF's `.html()` plugin and rasterizes with `html2canvas` directly instead, the same fix already proven on the marketing site after a real blank-PDF bug there (altaventureswebsite CLAUDE.md §71) — `.html()` computes PDF coordinates from the source element's real on-page position, which breaks for an off-screen-rendered element. `jspdf`/`html2canvas` are real new dependencies, used only by the lazy-loaded bill page.

**`functions/_lib/email.ts`'s `sendEmail()` gained an optional `attachments` param** (Resend's real shape: base64 `content`, no `data:` prefix) — every existing caller omits it and is unaffected.

**How this was tested:** `npm run build`, `npm run lint`, `npx tsc -p functions/tsconfig.json --noEmit` all clean. Live, end to end, against a shared local D1 with clientkeeper (two `wrangler pages dev` processes, matching `--persist-to`, the schema applied fresh, a hand-minted staff session cookie) — see clientkeeper's CLAUDE.md §39 for the full cross-repo methodology and the complete list of scenarios exercised (create → split → mark-paid → receipt issued → mark-unpaid reverses and voids the receipt → re-mark-paid issues a NEW receipt with the next sequence number → both milestones paid flips the bill to fully paid → cancel correctly blocked once any milestone is paid). A Playwright pass against the real rendered public page confirmed: the Payment Schedule and receipt sections render correctly, a real PDF actually downloads (`ALTAV-AR-2026-002.pdf`, confirmed via Playwright's own download event, not just that a button exists), zero console errors, zero horizontal overflow at 390px mobile, and the token-mismatch guard on the receipt endpoint returns 404 for a correct receipt id under the wrong bill's token. All scratch tooling (`wrangler.toml`/`.dev.vars`, the shared local D1 persist directory, the cookie-minting script, a scratch `playwright-core` install) removed afterward; confirmed via `git status`/`git diff package.json` that only the intended files changed.

**Known open items:**
- The schema migration (`bill_milestones`, `bill_receipts`) still needs to be applied to the live production database — this sandbox has no real Cloudflare/D1 access, same standing limitation as every schema change in this project's history. `CREATE TABLE IF NOT EXISTS` is safe to run against the already-deployed `bills` table as-is; existing bills simply have zero milestones until a one-time backfill is run (not done automatically — see the schema's own comment for the exact backfill SQL, which assigns each existing bill one "Full Payment" milestone matching its current total/status/paid_at).
- Real Resend email delivery (both the self-service and admin-resend paths) was exercised only against a deliberately-fake API key, confirming the request reaches Resend's real API and fails gracefully — same standing limitation as every email-sending feature in this project's history.
- `ALTAVENTURES_TIN` is still the unverified figure flagged since this feature's original build; unrelated to this round, not fixed here.
