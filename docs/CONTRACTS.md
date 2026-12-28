# eutimea: contracts that must not break

> The invariants of eutimea. These are not style preferences; breaking them corrupts data or the
> experience. Each one should have a **contract test**. Editing the app without honoring them introduces
> bugs.

## 1. A mirror, not parallel state

**Today** and **NOW** **do not invent state of their own**. They consume the sources and show what matters
today. Every source exposes a `getItemsForDate(date)` selector; Today aggregates those slices and renders the
**same completion keys** as the source pages. Never cache "done" in local component state: it is the easiest
mistake to make in React and the most destructive one here.

## 2. One source of truth for "done"

Checking something from Today, from the calendar or from the source page writes **the same** `source_key` to
`completion_log`. There is **one** row per (source, occurrence, item). Unchecking updates or removes that row.
There is no duplicate "done" anywhere.

## 3. Granularity of the occurrence key (the most load-bearing decision)

`source_key = ` `${sourceId}|${occurrenceKey}|${itemKey}`. The `occurrenceKey` depends on the granularity of
the source, stored in `sources.config_json.occurrence_granularity`:

| granularity | occurrenceKey | use | effect |
|---|---|---|---|
| `date` | `'YYYY-MM-DD'` | day (`list`), cycle (`cycle`), plan (`planner`), workout (`workout`) | checks that specific day |
| `week` | `'week-<monday>-dow-N'` | weekly rhythm | **resets automatically every Monday** |
| `identity` | `'fixo'` / `'mod-NN'` / `itemId` | book, permanent item | checks the item, forever |

Getting the granularity wrong breaks the weekly reset, lets last week's check leak into this one, or makes a
book "reset" by itself. It is a **tested** property of each source type, never improvised.

In `cycle`, automatic cadence and position in the cycle are different axes: "every 2/4 weeks" counts continuous
weeks since the source's epoch and **does not restart** when the cycle returns to week 1. A manual selection can
contain several weeks of the cycle; the legacy single number is still valid.

## 4. The reset is derived from the key, never destructive

The weekly reset happens because the **new Monday generates a new key** that has no row yet, so it renders
unchecked. **Never delete history to reset.** The history stays; what changes is the key being looked up.

## 5. No automatic rearranging

Rendering **recomputes the source** and then looks up "done" by key. An item **never moves** because it was
checked. Checking controls the real occurrence of that cycle; it does not rearrange the calendar. This applies to
cycle (Home), planner (Studies), workout (Gym) and rhythm.

## 6. Independent reading and legacy compatibility

Reading has a fixed name and its own books, with no supporting source. Categories are multiple tags on the book;
shelves are optional groupings linked to zero or more Areas. Deleting a shelf does not delete books. Personal
tracking, rereading sessions, daily presence and finishing are independent: "I read today" does not finish the
book. Today and the Assistant use the same domain operations as the library and the offline replica. Sync keeps
idempotent receipts and explicit conflicts, without holding back a local edit while it waits for the network.

The legacy `reading_list` keeps **two independent layers** as a fallback when there is no personal tracking:
- **read/done** → `completion_log` (`identity` granularity).
- **highlight/rereading** → `item_flags` (`highlight` flag).

This preserves the three-state machine for readings: marking as reading = highlight; crossing out = clears the
highlight; marking again over a crossed-out one = rereading. Never collapse the two layers into one column.

## 7. The calendar is the only source that writes its own rows

Only the `calendar` source creates/edits its own rows (`agenda_events` / `agenda_exceptions`). Recurrence is
**materialized in memory** from `recurrence_json` (freq/interval/byDays/until/count); **never** pre-store N
occurrences as N rows. Per-occurrence exceptions (`agenda_exceptions`) decide **"this day" vs. "the whole
series"** with an explicit scope dialog. Every other source is a mirror.

Calendar dates and times remain stored as **local wall time** (`YYYY-MM-DD` + `HH:MM`). Legacy events without
`agenda_events.time_zone` stay floating and are never reinterpreted. A new timed event explicitly carries the
IANA time zone in which the time was written; in that case, reading projects the same instant into each
participant's time zone but preserves the original date/time for recurrence, editing and `source_key`. All-day
events stay floating. **Today**'s date comes from the active device's IANA time zone; `users.time_zone` stores
only the last detected context, for jobs that run while the app is closed. Never infer an instant for a legacy
row.

The web return from Google Calendar OAuth accepts only known internal destinations: Calendar (default),
onboarding (legacy: the app takes you to Calendar) and Settings. The destination is bound to the single-use state
in D1 and to the authenticated account; the callback's query params never choose a free URL. Cancelling and
failing also return to the validated destination. Settings does not create calendars when it opens: creating
requires an explicit action. Native receipts keep the existing contract; the Settings destination is web only.

## 8. User data never goes through i18n

`categories.name`, `sources.title`, `source_items.title`, `agenda_events.title`, payloads: everything a person
typed is **locale-agnostic** and rendered verbatim. Only the UI chrome is translated. Changing the language
**never** alters saved data. Review rule: if you wrote `t(userValue)`, it is wrong.

## 9. Multi-user: scope in every query

Every data table has a `user_id` or reaches the owner through a parent table (source, page, invitation). D1
**has no row-level security**, so scope is the code's responsibility: **every** SELECT/UPDATE/DELETE filters by
the session's account, as owner or with explicit shared access (`sourceAccess` in `worker/lib/access.ts`). The
`user_id` never comes from the client or from the model. Forgetting it in one endpoint leaks data between
accounts. Cover it with a test.

## 10. No whole-state PUT

It is forbidden to "return/save the whole state on every write" (a pattern that once nearly caused data loss).
Mutations are **narrow** (one row/one key) and the client does **targeted invalidation** (TanStack Query), not a
global re-sync.

## 11. Anti-flash boot

An inline script applies the **theme + color-scheme** read from localStorage **before** the external CSS loads, with
a dark-by-default shield released after the first render. It prevents both a light flash and a wrong-theme flash.
The same goes for the cosmetic auth marker (which prevents the gate from flashing).

## 12. NOW: really draw at random

The `picker` (NOW) draws **one** random activity from the user's pool and, on "again", **draws again excluding the
one just shown**; it never steps through in sequence. It is an indecision button: it shows **one** thing, not
several at once.

## 13. Collaboration, copying and ownership do not mix

- **Sharing** keeps a single, living source. Access always goes through `sourceAccess`.
- **Inviting a friend** (`worker/routes/shareRequests.ts`, migration `0129`) creates a request, never access:
  friendship alone does not open a source. Until acceptance, the friend sees only the name of the source and of who
  invited them. The request is valid for 7 days and only while the two are friends and the inviter is the owner;
  the friend is identified by the friendship id, never by `user_id`. Ending the friendship deletes open requests and
  keeps what was already accepted; removing someone from the source also deletes their request.
- **Copying** creates new IDs and encrypts for the destination account; it never carries completion, history,
  members or invitations. Singleton sources remain unique in the destination routine.
- **Sending a copy** is a single-use invitation. The acceptance and all the inserts happen in the same `DB.batch`;
  failure means zero writes. Large inserts are grouped, and loads outside the operational margin fail before writing.
- **Transferring ownership** requires the recipient to already be a participant and to accept. Title, items and
  Calendar are re-encrypted for the new account; the previous account's private links are removed; the previous owner
  becomes a participant, and the change is audited.
- **Task assignee** is an optional relation, never a scoreboard. Only the owner or a participant can be chosen; when
  they leave the source, their assignments disappear.

Tests: `sourceCopy.test.ts`, `copyInvite.test.ts`, `sourceTransfer.test.ts` and `itemAssignee.test.ts`.

## 14. A timetable is information from the source, never a parallel calendar

- The canonical format is `sources.config.timetable`: weekly times belong to the source that explains them. A Routine
  can have a timetable; a free-standing timetable is a `timetable` source; legacy Studies is adapted from
  `config.classes` on read, without duplicating data.
- Only `PATCH /sources/:id/timetable-config` changes the generic timetable. Saving the rest of the Routine preserves
  the current version of the timetable read from D1, even with an outdated client.
- Calendar and Today only mirror `readTimetable`. They never materialize a class in `agenda_events`, `source_items` or
  `completion_log`; a timetable does not create attendance, checkboxes or misses.
- `label` and `detail` are personal text and use the source's encrypted sidecar. Structure (`weekday`, `start`, `end`,
  `id`, `cycle_day`) stays in `config_json`; `timetable_cycle_days` accepts 7, 14, 21 or 28 days, and
  `timetable_cycle_anchor` fixes the Monday of the cycle without mixing weeks. Copying and transferring re-encrypt for
  the new row or account.

Test: `timetableSource.test.ts`.

## 15. Premium themes: the server authorizes, and use does not earn a right

Until 2026-09-03, `PATCH /me { theme }` accepted **any string**, including names of themes that never existed. With
paid themes that stops being sloppiness and becomes the whole hole: the paywall would be just CSS, bypassed by a
one-line `fetch`.

- `PATCH /me { theme }` validates: unknown theme → **422**; Premium theme without the right → **402**. The client draws
  the padlock; the worker is what stops you.
- A theme in `FREE_THEMES` is open; for a Premium theme, the two doors are having a row in `theme_claims` or having the
  `themes` feature (`worker/lib/entitlements.ts`). The list of free/paid themes lives in `shared/themes.ts`, a single
  one imported by both sides.
- **Hydrating the user does not grant a right.** `claimAndListThemes` seeds a claim only for free themes. If it goes back
  to claiming the current theme, "I subscribed for a month and chose Sapphire" becomes permanent ownership. That is
  exactly what migrations `0049` and `0076` froze on purpose, once, for people who already used Jade/Amethyst or Linen
  **before** the corresponding paywall.
- Losing the plan **deletes nothing**: boot falls back to `tinta`, Settings explains it in one line, and the choice comes
  back by itself when the right does.

Tests: `premiumThemes.test.ts`, `themeClaims.test.ts`, `entitlements.test.ts`.

## 16. Sign-up, safe retries and billing

- Sign-up returns only `{ verification_required: true }`, with status 201, for new and existing addresses. Identity
  appears only after authentication. The CAPTCHA comes before the public lookup; `/auth/verify/signup/resend` requires the
  password and answers uniformly.
- Creating a source, template or item accepts an optional `request_id` UUID. The derived identity is scoped by account and
  operation; repeating the same attempt returns the resource already created.
- `/auth/native/authorize` requires a confirmed browser session and generates a five-minute code with a SHA-256 challenge of
  the attempt's secret. `/exchange` consumes the code atomically, verifies the secret and establishes the HttpOnly session.
  The return URL is fixed. No session token appears in JSON, URLs or JavaScript storage.
- Returning from checkout by URL grants no access; only the server's confirmation does. A theme preview neither grants a right
  nor saves the theme.
- Checkout and account deletion share a lock per account. Deletion only removes local data after confirming the removal of the
  Stripe customer, which ends the subscriptions. A lost checkout response reuses the same attempt; changing plans expires the
  previous checkout.
- Product and onboarding metrics accept only enumerated names, deduplicated per account, with no personal content. The
  collection preference also applies on the server, and turning it off deletes the events. Offline events are discarded. They are
  signals emitted by the client, not proof of retention, payment or conversion.

## 17. The screen does not wait for the network to show what the device already has

- The interface reads from the device first: the identity remembered by the encrypted replica, and the local replicas.
  `/auth/me` and sync confirm and correct in the background. A 401 closes the session as before.
- The server still authorizes every write, plan and access (§9, §15). Reading from the device grants no rights.
- Accepted: what changed on another device may look outdated for a moment, until sync answers. Forbidden: a "Loading…" that waits
  for the network when there is local data, and personal data stored in plaintext on the device to speed up opening (the local cache
  is encrypted like the replicas).
- The replicas share a single check of who owns the session (`src/lib/sessionOwner.ts`), which a login or logout invalidates through
  `sessionEpoch`.

## 18. Priorities of the day are personal, few and complete nothing

- Up to 3 per account and local day (`shared/todayPriorities.ts`, `today_priorities`, migration `0116`), chosen from what Today already
  shows. They store only the `source_key`, never text.
- Choosing does not complete. Checking a priority's row completes it through the common operation (`src/lib/completion.ts`), like the
  rest of Today.
- They belong to whoever chose them: on a shared board, one account's priority does not appear for the other. The Worker accepts only keys
  of sources the session can access (`sourceAccess`).
- Offline: the choice applies immediately through the account's local copy and goes up when there is a network. Between devices, the newest
  wins (`client_updated_at`); an old choice that arrives late does not undo the new one.
- An item that was deleted or left Today disappears from the priorities without an error; the next day the list starts empty.

## 19. A finished workout does not change when the plan changes

- Finishing the session (on any screen) goes through `src/features/workout/useConcludeSession.ts`: the check goes through the common completion
  operation and, on the first completion of the day, each exercise in the plan gets the `sheet` flag on its key for the day (`loadKey`), with
  name, sets and reps.
- That day's summary reads this snapshot (`executedSheet`). Editing, reordering or deleting exercises later does not rewrite what was done.
  Unchecking does not delete the snapshot.
- Days completed before this rule have no snapshot and are still read from the current plan. Nothing is rewritten.

## 20. A Notebook image is private, outside the document and encrypted

- The page body stores only `[[image:ID]]` (`src/features/writing/richtext.ts`). No blob, data URL or external address becomes a Notebook image;
  pasting `![](https://…)` is still text.
- The image lives in `note_images` + `note_image_chunks` (migration `0118`), in chunks of up to 48 KB of base64, each encrypted with the DEK of the
  account that owns the page (context `note_image_chunks/<id>/chunk:<n>`). No R2.
- Uploading and viewing require access to the page (`noteAccess`, owner or member of the branch); identity comes from the session. The response goes
  out with `Cache-Control: private`, `nosniff` and CSP `sandbox`.
- The device shrinks the image before uploading (1600 px, WebP/JPEG, no EXIF), up to 1.2 MB per image, with a ceiling of 100 MB per owner account.
  Deleting the page deletes the images; so does deleting the account.
- The export lists each image with its download address, without the bytes in the JSON.
- An image removed from the text stays stored until the page is deleted (cleaning up orphans is pending).
