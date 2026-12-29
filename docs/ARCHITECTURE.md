# eutimea: architecture and decisions

Structural decisions and the reason for each one. Invariants are in `CONTRACTS.md`, schema changes in
`DATABASE.md`, encryption in `ENCRYPTION.md`. Descriptions of screens and routes are best read in the code.

## 1. What it is

It organizes a routine in an easy, centralized way. The **Weekly rhythm** is the anchor for building habits, and
**Today** mirrors the day: practices, tasks and events. The other tools are optional and can be hidden.

## 2. Principles

1. **Modular, with one anchor.** Everything can be created, renamed, recolored, reordered and hidden. The only
   requirement is the first practice in the Weekly rhythm, chosen by the person.
2. **User data ≠ UI.** What a person types is locale-agnostic; only the interface is translated (`CONTRACTS.md §8`).
3. **A mirror, not parallel state.** Today and NOW reflect the real sources; checking anywhere writes the same
   canonical key (`CONTRACTS.md §1–2`).
4. **Narrow mutations.** Never save the whole state; each write is a small domain operation shared by the interface,
   the Assistant and sync, with targeted invalidation (`CONTRACTS.md §10`).
5. **Consistency is rewarded, and coming back is always possible.** Planning and following through earns a streak, XP
   and rewards; losing the streak hurts, but there is a way back that can be earned, and nothing earned is taken away
   (§13).

## 3. Stack

| Layer | Choice | Why |
|---|---|---|
| Host | **1 Cloudflare Worker** with Static Assets (SPA) + API `/api/*` | A single script; the Worker controls fallback, status and metadata of public pages |
| Database | **Cloudflare D1** (SQLite), handwritten SQL, no ORM | Single source of truth; explicit queries that can be audited per account |
| API | **Hono** + **Zod** | Typed router and validation of every body |
| UI | **Vite + React 19 + TypeScript** (SPA) | Client-side app |
| Routes | **TanStack Router** | Nested layouts; every private screen other than Today loads on demand |
| Server state | **TanStack Query** | Optimistic with rollback, and invalidation by key |
| UI state | **Zustand** | Small global state (theme, language, panels); never "done" |
| Offline | **Dexie** (IndexedDB) | Encrypted local replicas per tool (§6) |
| Style | **CSS tokens + CSS Modules + Tailwind v4** | A theme = different token values. New screens use a CSS Module; older ones still have global CSS isolated by class prefix |
| i18n | **i18next** (pt/en/es/de/fr/it) | One interface, six languages; regional conventions through `Intl` |
| Auth | HttpOnly session cookie (hash in D1), password + Google | The session is the only identity authority on the server; the client opens with the remembered identity and confirms in the background |
| Mobile | **Capacitor** over the same build (§10) | One codebase for web, Android and iOS |

The code has three trees: `src/` (client), `worker/` (server) and `shared/` (contracts, schemas and engines used by both;
the Worker imports them by relative path).

## 4. Content model

```
Category (Area) ──< source_categories (M:N) >── Source
```

- An **Area** groups sources. The schema allows `parent_id`, but the UI exposes **a single level**; the data does not block a
  future return. The visible name is Areas; the `categories` identifiers stay.
- A **Source** generates real data and can be in several Areas; crossing something out in one place crosses it out everywhere,
  because the check is by `source_key`, never by the Area where it was seen.
- **`hidden` at every level:** disappears from the menu and from Today without deleting data.
- **Essentialist creation:** few entries with internal configuration (a variation never becomes a new entry). Rhythm, Calendar,
  Tasks and the Picker are **singletons**.
- **Onboarding:** does not block. On the first login the account stores `users.onboarded_at` and lands on Today; an empty Today
  offers the first practice in the Rhythm (habit and days chosen by the person, with no ready-made week), a task or an event, in
  dismissible cards (dismissals are stored in `users.hints_seen`). No price appears at entry. Completion is stored in the account
  and never inferred from local content, because a new browser has an empty replica.
- **Pausing a routine:** `config.pause = { from, until }` in `cycle`, `workout` and `planner` (`shared/routinePause.ts`; `until`
  is the last paused day, `null` = until resumed). The engines apply it by date; the routine's own page keeps showing the plan.
  In `planner`, only through the `set_pause` mutation.
- **Notebook per subject:** `disciplines[].notebook` points to the folder (`note_pages.id`). It is only a pointer: a deleted
  folder is treated as no link.
- **Collaboration, copying and ownership are different contracts** (`CONTRACTS.md §13`).
- **Domains outside `sources`:** Notebook (`note_pages`), Reading (`reading_*`, since `0088`) and Finance (`finance_*`) have their
  own tables but use the same access, encryption and sync rules.

## 5. Source types (`sources.type`)

| type | behavior | granularity (CONTRACTS §3) |
|---|---|---|
| `rhythm` | practices by day of the week, in moments (morning/afternoon/evening) **without times** | `week` (resets on Monday) |
| `list` | items of the day, checkable, daily reset | `date` |
| `tasks` | persistent board: sections, priority, subtasks, trash | `identity` |
| `cycle` | tasks by day and week interval, or explicit weeks of a cycle (Home) | `date` |
| `planner` | plan of weeks/days with concrete dates (Studies) | `date` |
| `timetable` | weekly timetable; information without completion | n/a |
| `workout` | workouts in A/B/C… rotation or fixed days | `date` |
| `calendar` | calendar with recurrence and exceptions (the only one that writes its own rows) | n/a |
| `shopping` | shopping list with quantity and price | `identity` |
| `picker` | pool of activities; draws **one** (NOW) | n/a |
| `note` | simple Note with its own text body (not the Notebook) | n/a |
| `reading_list` | legacy; new Reading lives in `reading_*` (`CONTRACTS.md §6`) | `identity` |

A source's structure is stored in `sources.config_json`; personal text in that configuration goes to an encrypted sidecar. A
timetable is information from the source, never a parallel calendar (`CONTRACTS.md §14`).

## 6. Offline and sync

- Each main tool has an **encrypted local replica** (Dexie) with a queue of operations (outbox). A write appears immediately; the
  server is still the source of truth, but the screen does not wait for it: it opens with the device's identity and replicas, and
  the server reconciles later (`CONTRACTS.md §17`).
- The local key is a **non-exportable** AES-GCM 256 key, per account and device. Deleting the account erases every replica and key on
  the device (`src/features/local/purge.ts`). Signing out only closes the replicas: erasing the local queue would lose offline
  writes that have not synced yet.
- A replica that does not open answers "not mine" (`src/lib/localSource.ts`) and the write goes through the API, so one broken tool
  does not take the others down.
- The protocol is in `shared/<tool>/sync.ts`, validated on both sides: pull by version cursor (with tombstones) and push with
  `operation_id` and `base_version`. The server applies it through the common domain operation and returns `applied` or `conflict`;
  the receipt makes resending idempotent.
- Triggers in D1 also version writes that come from old routes, so no client misses a change.
- A conflict does not resolve itself: the person chooses between the server version and the local one.
- The Worker uses Smart Placement: D1 is far from Brazil (~115 ms per query), so the request runs near the database and pays for one
  long trip instead of one per query.
- Known issue: the pattern is implemented per tool (client `src/features/*/local/`, server `worker/<domain>/sync.ts` and the
  `<x>_sync_*` table trio), not in a common engine. A protocol fix has to be replicated in all of them.

## 7. Language, region and time

- Six languages; the saved choice is in `users.locale`. Without one, the browser language applies and, if it is not supported,
  English. English (`common` and features) is bundled; the other languages load on demand as static JSON, kept by the service
  worker. A small file that Vite embeds as `data:` is decoded directly, because the CSP blocks `fetch` of `data:`.
- Region, time zone, start of the week, hour cycle and date format come from the active device. Only the last detected context is
  saved, for jobs that run while the app is closed (reminders, sync).
- Changing the language **never** touches user data. Today turns over in the device's time zone. New timed events store the IANA time
  zone and are projected into the reader's; legacy rows stay floating (`CONTRACTS.md §7`).
- The six `common.json` files keep key parity. There are no separate products per country.

## 8. Themes

- **Primitive** and **semantic** tokens; components use only the semantic ones.
- Theme by `[data-theme]` and light/dark/automatic mode by `[data-mode]`. **tinta** is the default and the only free one. Ids are
  theme names, never UI vocabulary; visible labels come from i18n. The catalog lives in `src/theme/applyTheme.ts` and
  `shared/themes.ts`; a new theme goes into both.
- A theme with its own language (not just color) uses `src/theme/themeCharacter.css`. A removed theme falls back to the default through
  `normalizeTheme`, without a migration.
- **The server authorizes:** `PATCH /me` answers 422 for an unknown theme and 402 for a paid theme without the right; the picker only draws
  and opens the preview (`CONTRACTS.md §15`).
- **Claim vs. plan:** a claim is a permanent right for people who used the theme before the paywall (`theme_claims`); a plan is access while
  it lasts. Using a paid theme during a subscription does not become a claim, otherwise one month would buy the catalog forever.
- An inline script applies theme and mode before the CSS (`CONTRACTS.md §11`); its hash is in the Worker's CSP and in `public/_headers`.

## 9. Paid plan and Assistant

- The core is free. Premium unlocks the features in `PREMIUM_FEATURES` (`worker/lib/entitlements.ts`). The Worker authorizes through
  `entitlements`, never through the UI; a paid route answers `402 premium_required` with the feature, and data never disappears for lack of
  a plan.
- Web billing through Stripe (signed webhook); stores through RevenueCat, with separate rights.
- Switching accounts in the app: signing out (or deleting the account) calls `Purchases.logOut()`, so the SDK does not stay identified as the
  previous account. RevenueCat's "transfer to new App User ID" default applies: if another account restores with the same store account, the
  purchase moves to it and the previous one loses Premium. The `TRANSFER` webhook asks RevenueCat again about each id in `transferred_from` and
  `transferred_to` that is one of our accounts, without waiting for the 6-hour reconciliation. The option is in the RevenueCat dashboard
  (Restore behavior).
- **Assistant:** Workers AI, coordinated by a Durable Object and a Workflow, with a budget reserved before each inference. The model only chooses
  small, typed tools; `user_id`, authorization and encryption stay on the server. Writing requires an explicit verb in the current message and
  uses the same domain operations; the receipt (`assistant_mutations`), not the model's answer, proves the change. Conversations are encrypted
  and visible only to the account. Web search (Brave) works only by closed categories and without routine text.

## 10. Native apps

- Capacitor packages the same `dist/`. `/api` calls use native HTTP to `https://eutimea.com`, with the backend's HttpOnly cookies.
- Login happens in the system browser; the app receives a short code and proves the secret created on the device. No session token appears in JSON,
  URLs or JavaScript storage.
- Android disables automatic backup and cleartext HTTP traffic.

## 11. Integrations

- **Email:** Cloudflare Email Service (`EMAIL` binding), sent only from the configured address, without SMTP or an external SDK. A failure does not
  expose the recipient, code or content in the logs.
- **Google Calendar:** authenticated sync in `/api/google-calendar/*`, in batches run by the 10-minute cron; refresh tokens are encrypted. ICS remains a
  separate import/export path.
- **Content encryption:** done by the Worker, with one DEK per account, before anything enters D1; functional metadata in plaintext; E2E is future and
  optional (`ENCRYPTION.md`).

## 12. Risks to watch

- **Key granularity:** a mistake breaks the weekly reset or leaks last week's check. A tested property, never improvised.
- **Multi-user scope:** D1 has no RLS; every query filters by the session's account or by `sourceAccess`. Code and test.
- **Parallel state:** easy to regress with local state in React. Shared hooks and contract tests.
- **Recurrence** (DST, `count`, "this day" vs. "the series"): a single tested module (`shared/recurrence.ts`).
- **Layered rate limiting:** login, sign-up, sign-up code, reset request, ICS and Assistant use edge bindings (`RL_*`); the rest uses the in-memory
  limiter, which resets per isolate. Against abuse aimed at one account, the limit is per account in the database (code guesses, one reset email every
  2 minutes). A change to a public surface reviews which layer protects the endpoint.

## 13. Progression

Decision of 2026-11-02. eutimea wants retention and continued use, with non-aggressive conversion to Premium; the references are Duolingo (streak,
freeze, recovery, friends) and Microsoft Rewards (daily set, multi-step cards, levels). The base already existed: the Rhythm streak, complete days
(`rhythm_day_recognitions`), milestones (`rhythm_milestones`), widgets and notifications. It evolves; it does not get a parallel structure.

- **What is visible (2026-12-27).** The interface shows the streak, freezes (which act by themselves), pause, a milestone on the day it happens, and friends
  without a scoreboard. XP, levels, XP exchange, missions, the weekly card, the list of milestones, the weekly scoreboard, the duo challenge and nudges
  left the screens; a nudge from an old app is recorded without a notice. The server keeps computing and storing everything the rules below describe, for
  apps already installed and so that nothing earned is lost.
- **One central cycle (2026-11-10).** Check a habit → "Day N of 7" in Today's streak line → offer of a reminder after the first habit → friend invitation →
  celebration at the 7-day milestone. Today shows only one invitation at a time, always after what there is to check. While the account has never completed
  7 days in a row (`best < 7`), Progress shows only the streak, the first week, the freezes and the friends; the rest opens later. If the streak falls
  before day 7, the line returns to day 1 without commenting on the fall.
- **Account streak.** A day counts with at least one **planned** item completed: something that existed before the start of the local day and fell on it (a
  Rhythm practice, a dated task, a workout, an assignment). Something created and completed on the same day is worth little and does not sustain the streak by
  itself, except for a Rhythm practice and a workout, which count from the day they are created (the first practice checked on sign-up day is day 1). A day with
  nothing scheduled in the Rhythm is neutral. Today stays open until it turns over in the account's time zone.
- **A complete day** (the whole Rhythm for the day) stays as it is and becomes the "perfect day".
- **The day is that of the check, not of its arrival.** An offline check synced later counts on the day it was made. The streak belongs to whoever checked
  (`completion_log.user_id`), never to the shared source. Losing a streak because of sync is a serious defect.
- **Recorded at the check, not recomputed on read.** The hook is `setCompletion` (`worker/sources/completion.ts`), used by the interface, sync and the
  Assistant. Reading, Notebook and Finance do not use `completion_log` and come in with their own rule.
- **XP and levels** (`shared/xp.ts`) derive from the streak credits, recomputed on each read: Rhythm practice 10, workout session 15 (set 2), another planned
  item 5, created and checked on the same day 1 (up to 5 per day), a day with the complete Rhythm 20. Unchecking takes away only while the day is open. Level n
  starts at 50·(n−1)·n XP (100, 300, 600…); the highest level is stored (`account_streak_state.level`) and never drops. Reading is a habit: a day with recorded
  reading (`reading_days` or `reading_daily_entries`) counts for the streak and adds 5 XP. Finance is organization: a day with an entry adds 3 XP and does not
  sustain the streak. Notebook: a day on which the person wrote in the body of a page (`writing_days`, migration `0114`, recorded after the write is accepted and
  never blocking it, for whoever wrote, including on a shared branch) adds 3 XP and does not sustain the streak; renaming, moving and encrypting do not count. It
  counts by the day of arrival at the server and starts without a past, because `note_pages` stores only the last edit.
- **Streak milestones** (`shared/accountMilestones.ts`, `account_milestones`, migration `0115`): 7, 14, 30, 50, 100, 200, 365, 500 and 1000 days in a row. Each is
  earned once in the life of the account, stays recorded (a break does not remove it) and is worth 50 XP. When reached by the current streak, it is announced in
  Today's line on that day (respecting `rhythm_celebrations_hidden`); what the best streak had already reached comes in silently.
- **Daily missions** (`shared/missions.ts`, `daily_missions`): three per day, the first always "earn 30 XP", the other two drawn deterministically by account and day
  from what the person uses. Stored on the first read of the day; a completed one does not go back. 10 XP each, plus 20 with all three.
- **Weekly card** (`shared/weeklyCard.ts`, `weekly_cards`): 5 days of the week (Monday to Sunday) with 2+ missions complete the card once a week; it is worth 1
  freeze from that day on (within the limit) and 50 XP.
- **XP has a function: a balance exchanged for freezes** (`xp_spends`, migration `0123`, `FREEZE_PRICE_XP` in `shared/xp.ts`). Accumulated XP defines the level and never
  drops; the balance is the accumulated amount minus what was exchanged. A freeze costs 100 XP, only below the storage limit and at most one exchange per day
  (`POST /completion/account-streak/freeze`). Missing a day never removes XP. XP cannot be bought or converted into anything paid, and there is no XP betting.
- **Freezes and recovery** are earned, never sold. Every account starts with 2 freezes, earns 1 every 7 days in a row and can exchange XP balance for more; Free stores up
  to 2, Premium up to 5. A scheduled day without credit uses one automatically. Without a freeze, breaking a streak of 3+ days can be recovered with 3 days in a row of
  credit, once every 30 days, for everyone. A frozen or recovered day stays recorded (`streak_freezes`): losing Premium reopens nothing. It applies only to days after
  the account's first read (`processed_through`), with nothing retroactive.
- **Rewards:** freezes and XP. Every 4 cards, at most once every 90 days (`shared/premiumReward.ts`, `premium_rewards`): 2 freezes, for everyone. The 7 days of Premium for
  Free accounts have been **off** since 2026-11-10 (`PREMIUM_DAYS_REWARD_ENABLED`): Premium that expires is felt as a loss. The old rule (an `entitlements` row with
  `source='reward'` and an expiry) remains in the code behind the switch, and whoever already earned it keeps it until it expires. Subscribing during the gift converts
  the row to `billing`. A theme is not a reward (`CONTRACTS.md §15`).
- **The notification** of a streak at risk replaces the evening check-in; it does not add a new one. The widget snapshot carries `accountStreak` and `accountCredited`
  (`src/lib/nativeWidgets.ts`); in the evening, with a streak of 1+ days and the day still without credit (nor a check made after the snapshot), Android (`Notifier.kt`)
  and iOS (`NoticePlan.swift`) show that the streak ends today.
- **Friends** only by invitation (`worker/routes/friends.ts`, migration `0111`): each account has its own link, stored as a hash and replaceable (`/friend/:token`); whoever
  accepts becomes a friend of whoever invited, and either one can undo it. The friend sees the display name, the streak number, the level and whether the day already
  counted, read from a snapshot stored when the streak itself is read (`account_streak_state.current_streak`/`last_credit_on`); never an item name or text. No search by
  email and no public profile. `users.friends_hidden` (Settings) hides everything from friends.
- **Shared streak and nudges** (`shared/friendStreak.ts`, `friend_nudges`, migration `0113`): days in a row on which both counted the day, strictly (one person's rest ends it
  for both). Nudge: one per day for a friend who has not counted the day yet; it appears when the recipient opens the app and, on devices with web push on, as an empty
  notice: the service worker asks only for the type (`GET /api/push/notice`) and shows a fixed text with no name. Each account can turn this notice off in Settings
  (`users.nudge_push_off`, migration `0117`). There is no server push in the native apps yet.
- **Week with friends:** the XP each friend earned from Monday to Sunday, in their time zone, is computed when the list is read from what is stored
  (`worker/lib/friendWeek.ts`), so it does not depend on the friend opening the app. The `week_xp`/`week_xp_start` columns from `0120` store only the account's own number.
  There is no scoreboard among strangers and no prize for position.
- **Duo challenge** (`shared/duoWeek.ts`, `duo_weeks`, migration `0121`): 5 days of the week on which the account and the same friend counted the day complete the challenge, once
  a week and per account, and earn 30 XP. It is recorded when a check comes in (`recordDuoWeeks`, called by `setCompletion`), for both; `GET /friends/list` only reads.
- **No ads** (decision of 2026-11-09): the revenue is Premium. Ads do not pay the bills with the current base, and they cost the trust of an app that holds a person's routine.
- **Existing accounts:** the streak is rebuilt from history, nobody starts from zero; whoever hid their progress (`rhythm_progress_hidden`) keeps it hidden.
