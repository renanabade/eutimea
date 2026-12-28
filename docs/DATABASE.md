# Changing the database: what to know first

How to change the D1 schema without breaking people who are already using the app. Companion to
`CONTRACTS.md` (what the data must never violate) and `ENCRYPTION.md` (classification and operation of
the encryption). What each migration does is described in the header of its own `migrations/NNNN_*.sql`.

---

## The fact that governs everything else

**Rolling back the Worker does not undo D1.** A Worker version records code, config and bindings, not
the state of the database. `wrangler rollback` restores the code and leaves the schema where it was.

> Once a migration has been applied in production, going back to the previous Worker version means
> **running old code on a new schema**. If the old code cannot operate on the new schema, rollback is
> no longer a way out.

---

## The method: expand → migrate → contract

Every incompatible change becomes **three** releases, never one (Fowler's *Parallel Change*).

| step | what goes in | what the old code sees |
|---|---|---|
| **expand** | the NEW structure, next to the old one. Nothing is removed. | no difference; it keeps reading the old one |
| **migrate** | the code starts writing to both and reading from the new one; old data is converted | it works, because the old one is still being written |
| **contract** | the old structure goes away | no old code is running any more |

Between `expand` and `contract`, rollback keeps working. Outside this method, it does not.

Example in this repo: `0019` added `title_enc`/`body_enc` **next to** the plaintext columns, with an
`enc` flag deciding which one applies. Plaintext and ciphertext coexisted until the commit that emptied
the plaintext.

---

## Why there is no `down.sql`

All migrations are forward-only, and **this is deliberate**. An automatic down migration in production
is usually written without tests, runs at the worst moment and destroys the data the upgrade created.
The useful question is:

> **If I publish code B + migration B and need to take the Worker back to A in five minutes, can A
> still operate on the new schema?**

If so, there is no down migration to write. If not, the change was not ready: it still has to be split
into expand/migrate/contract.

---

## Rules learned

- **Release order:** verifiable backup → `npm run db:apply:remote` → `npm run deploy`. The migration
  comes before the Worker that depends on it. When it grants or preserves a right (like `0049`, for
  themes), reversing the order makes someone lose that right.
- **A new column the previous Worker does not know:** the Worker's `INSERT` does not mention it (the
  new value goes in through an `UPDATE` in the same `batch`), so the previous Worker can keep writing
  to the new schema.
- **A new field in a synced document:** old web clients reject the field in the strict pull until they
  reload. That is accepted, but the release has to plan for it.
- **A migration with bootstrap and triggers** is applied whole, as one unit. Never run its statements
  one by one with traffic in between.
- **A new domain built from legacy data** (e.g. `0088`, Reading): copy preserving IDs and ciphertext
  byte for byte, record the original encryption context (`crypto_table`) and use triggers to mirror
  writes from old clients. Never re-encrypt with the new table name.
- **Sync for a new tool** follows the existing trio: `<x>_sync_clock`, `<x>_sync_versions` (with
  tombstones) and `<x>_sync_receipts`, without rewriting existing data.
- **Metrics** store only enumerated names and dates, never content; they respect the opt-out (which
  deletes the rows), are part of the export and go away when the account is deleted.
- **`DROP` or a table rebuild** (the SQLite pattern for changing a constraint: create the new one,
  copy, drop the old one) requires a dated backup immediately before, checking the Time Travel window
  (30 days, Workers Paid) and knowing what the old code does without the table. Time Travel and the
  `.enc` kept outside Cloudflare are different safety nets; neither replaces the other.

---

## What the tests prove, and what they do not

`tests/helpers/worker.ts` starts an ephemeral D1 and applies **the same chain of migrations that
wrangler runs**. It proves that the chain runs from scratch, in order, without errors.

**It does not prove that data is preserved**, because the database starts empty. A migration that drops
a column with content passes. A change that converts or moves data needs a test that **seeds the old
state** and checks the content afterwards (like `tests/agendaCrypto.test.ts` and
`tests/financeSyncMigration.test.ts`). A backfill of rights is proven by a route test with seeded data,
not by the migration.

---

## Scope by account

`CONTRACTS.md §9`: D1 has no row-level security. A new table with personal data has
`user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` and an index on `user_id`, or reaches the
owner through a parent table with cascade. Every read filters by the session's account or goes through
`sourceAccess`. A query without a filter does not fail: it returns someone else's data.

A column that stores an account id without a cascading FK (the `<x>_sync_versions.owner_id` columns, the
Assistant budget's `user_neurons:<id>` resource) needs an explicit line in `DELETE /me`
(`worker/routes/auth.ts`), otherwise it survives account deletion. `tests/account.test.ts` checks this.

---

## User content is stored encrypted

Text a person wrote is **Class C** (`ENCRYPTION.md`): plaintext column + `<column>_enc` + `enc` flag.
Structure (ids, positions, dates, colors, counts) stays in plaintext. A new table or column with personal
text must:

- be added to `worker/lib/exportCrypto.ts` and to the `GET /auth/export` query, otherwise the export
  returns ciphertext or omits the data;
- get a marker in the plaintext dump test, otherwise the test passes without looking at the column;
- be added to the SELECTs in `sourceCopy` / `sourceTransfer`, which **re-encrypt** when ownership changes
  (a handwritten column list once forgot a column and erased the location of calendar exceptions).

---

## The key, and what happens if it disappears

`CONTENT_KEK` (a Workers Secret) wraps one DEK per account in `content_keys`. **The backup does not cover
losing the KEK.** Since `0045`, each DEK has a second envelope sealed with a rescue public key whose
private half never touches Cloudflare. How to generate the pair, what to do on the bad day and the test
that proves the whole path are in `ENCRYPTION.md`.

Changing the rescue key means running `POST /api/admin/crypto/rescue-backfill`, with no new migration.

---

## Before applying in production

- [ ] `npm run verify` passes
- [ ] the change is additive, **or** was split into expand/migrate/contract
- [ ] old code can operate on the new schema, or rollback was consciously ruled out
- [ ] every new query filters by the session's account
- [ ] new personal text was added to `exportCrypto`, to the export and to the plaintext dump test
- [ ] if it converts data: there is a test that seeds the old state and checks the content afterwards
- [ ] a verifiable backup from right now (`npm run backup`), with a second copy
- [ ] explicit OK from the owner for `npm run db:apply:remote`, which is separate from `npm run deploy`
