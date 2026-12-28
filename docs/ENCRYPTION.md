# Content encryption: what it is, and what to do on the bad day

This document covers what is still run or consulted: **how data is classified**, **how the key is
structured** and **the rescue**. Companions: `CONTRACTS.md` (what the data must never violate) and
`DATABASE.md` (how to change the schema without breaking current users).

---

## A new column with personal text: the three obligations

This comes first because it is a mistake this project has already made. A new Class C column needs **all
three**, and none of them complains if it is missing:

1. add it to `worker/lib/exportCrypto.ts`, otherwise the data export hands the user **raw ciphertext**.
   This happened with the timetable sidecars.
2. give it a marker in `tests/dumpWithoutPlaintext.test.ts`, otherwise the acceptance criterion below passes
   **without ever looking at the new column**.
3. add it to the SELECT in `sourceCopy` / `sourceTransfer`, which **re-encrypt** when ownership changes. A
   handwritten column list there once forgot a column and erased the location of calendar exceptions on
   every transfer.

---

Notebook images (`note_image_chunks.data`, migration `0118`) are encrypted in chunks with the DEK of the
account that owns the page. They appear in the export as a list with download addresses (the bytes do not
fit in the JSON) and in the dump test. A page never changes owner, so there is no re-encryption on
transfer.

## Two MODES, not stacked encryption

Independent reading (`0088`): new books encrypt the title and the full payload, including tags, with AAD
`reading_books`; new shelves encrypt the title with AAD `reading_shelves`. Migrated rows keep their IDs and
ciphertext byte for byte; `crypto_table` records `source_items` or `sources` for decryption and export. Do
not re-encrypt using the new table name. The legacy category configuration is preserved as it was, while
new tags live in the encrypted payload. The export includes the new domain, and deleting the account
removes its rows through the FK. Native books are not transferred by `sourceTransfer`; legacy books keep
receiving re-encrypted updates from the old path through the migration's mirroring.

```
enc_mode = 'server'  (default, all accounts)
  browser --TLS--> Worker --AES-GCM(DEK)--> D1 (ciphertext)

enc_mode = 'e2e'     (future, optional)
  browser --AES-GCM(user's MK)--> Worker (already receives ciphertext) --> D1
```

Never `AES_server(AES_e2e(text))`. One mode per account. That avoids most of the complexity.

## The three classes of data

**Class A: operational identity** (stays in plaintext; support needs it):
`user_id`, email, `display_name`, provider, account status, creation dates.

**Class B: functional metadata** (stays in plaintext; the Worker has to compute with it):
`date`, `start_time`, `end_time`, `recurrence_json`, `position`, `hidden`, flags, `tone`, all of
`completion_log`. `source_key` is made only of IDs and dates (`sourceKey(sourceId, occurrence, itemId)`)
and never embeds user text. This does reveal real metadata (when and how often there are events), so **it
must be stated in `/privacy`**.

**Class C: user expression** (ALWAYS encrypted before it enters D1).
The rule is deliberately absolute, so that nobody has to decide case by case whether "Gym" is sensitive
enough:

> **Every string whose origin is "the user wrote or named this" is encrypted.**

| Table | Columns |
|---|---|
| `note_pages` | `title`, `body` |
| `agenda_events` | `title`, `location` |
| `agenda_exceptions` | `payload_json` (that day's title/location, split into encrypted columns) |
| `source_items` | `title`, `payload_json` |
| `sources` | `title`; `sections_label_json`/`sections_label_enc` (Tasks section labels); `planner_text_json`/`planner_text_enc` (subject labels, room/teacher and custom names in Studies) |
| `categories` | `name` |
| `scenarios` | `name` |
| `finance_subscriptions` | `name`, `card_label`, `note` (Finance V1, 0050) |
| `assistant_conversations` | `title` (0069) |
| `assistant_messages` | `content`, `result_json` (answer, signature and receipt; 0069) |

Assistant conversations are private to the account: they take no part in copying, sharing or transferring
sources. Title, messages and result are encrypted with the context of their own table/row/field; the export
decrypts them, and deleting the account removes both tables.

**Outside Class C, as a justified exception:** `suggestions.text`. It is written *for the operator*;
encrypting it with a key the operator does not use would stop the legitimate recipient from reading it. It
stays in plaintext, and the screen says so.

**Closed in 0025** (`migrations/0025_tasks_section_id.sql`): the last table with plaintext.
`sources.config_json.sections`/`section_links` (Tasks) mixed the NAME of the section with the IDENTIFIER used
to link item and section. It moved to the `{id, label}` model (the same as `shelves`/`disciplines`):
`config_json` keeps only the ID (a structural reference), and the label is encrypted separately in an
`{id: label}` map in the columns above. See the section-by-ID comment in `worker/lib/sourceCrypto.ts`.

**Closed in 0041** (`migrations/0041_planner_config_crypto.sql`): the Studies timetable stays in the source's
configuration and never becomes an item or a check. Days, times, colors and ids remain in `config_json`; only
the strings the person wrote go to an encrypted map, saved atomically with the structure. Mutations use a
narrow intent + `config_version`, so two tabs cannot overwrite each other's whole timetable.

## Key structure (KEK/DEK envelope)

```
CONTENT_KEK  (Workers Secret, `wrangler secret put`, NEVER in D1)
     │ wrap
     ▼
DEK per (user_id, scope)  → content_keys.wrapped_key   [table from migration 0019]
     │ AES-256-GCM
     ▼
content → *_enc columns
```

The root key **is not in D1**. A full dump of the database does not contain the KEK, which is what makes the
dump useless. Rotating the KEK re-wraps the DEKs without re-encrypting a single row of content.

The secret is set with `wrangler secret put CONTENT_KEK`, like `STRIPE_SECRET_KEY` and
`TURNSTILE_SECRET_KEY`.

**AAD is mandatory** in every field, as in `src/lib/crypto/envelope.ts`: `<rowId>:<field>:<version>`.
Transplanting ciphertext between rows or fields fails in GCM.

## Acceptance criterion (automated)

> Export the whole D1 and verify that **no Class C string appears in plaintext** in the dump.

This is a test, not a manual inspection. It is the literal translation of the concern that started all this:
opening the database should not let you read anyone's life.

## What the limitation is, and how to talk about it

This does **not** make the owner unable to read the content. Whoever can publish code to the Worker can
publish code that decrypts. What changes is the size of the step:

```
before: open D1 → click the table → read someone's diary
after:  get deploy permission → deliberately change the software →
        publish malicious code → extract content
```

That is a huge difference, and an honest one. The promise to write in `/privacy` is **"your personal content
is not stored as readable text in the database"**, never "not even we can read it". The second sentence would
only be true in E2E mode.

It is also a real access policy: a future support team can have access to identity and status without
receiving calendar, notes and lists along with them. Privacy by architecture, not by code of conduct.

---

# THE RESCUE KEY (migrations/0045_kek_rescue.sql)

What happens if the key that holds the encryption together is lost.

## The problem it closes

`CONTENT_KEK` wraps each account's DEK. **The backup does not cover losing it:** the D1 dump holds ciphertext
and wrapped DEKs, so without the KEK a perfect backup is unreadable. One secret, kept in one place, was a
single point of failure for the content of every account.

Each DEK now has **two** envelopes: the operational one (AES-GCM with the KEK, used on every request) and the
rescue one (RSA-OAEP with a public key whose private half never touches Cloudflare).

This does not weaken the threat model, which is *"whoever has access to the database cannot read content"*:
the private key is neither in the database nor in the Worker. Whoever dumps D1 still reads nothing.

## Initial ceremony: once, and without hurry

1. `node scripts/generate-rescue-key.mjs`. It does not touch the network; it only prints.
2. The **private** key goes to two independent places. Two that can be lost for the same reason (two folders
   on the same computer, two files on the same drive) count as one.
3. The **public** key and its fingerprint go into `[vars]` in `wrangler.toml`. They are versioned on purpose:
   you can see which rescue key is in force by reading the repository.
4. `npm run deploy`.
5. **Selftest before anything else:**
   ```
   curl -X POST https://example.com/api/admin/crypto/selftest \
     -H "x-crypto-admin-secret: $CRYPTO_ADMIN_SECRET" \
     -H "Origin: https://example.com"
   ```
   `checks.rescue_ok` must be `true` and `rescue_fingerprint` must match the one you stored with the private
   key. `false` means the public key and the fingerprint come from different pairs. That is the easiest
   mistake to make and the most expensive one to find late, because everything would keep encrypting
   perfectly and only fail on the day of the rescue.
6. **Backfill the DEKs that already exist** (created before 0045, with an empty rescue envelope):
   ```
   curl -X POST https://example.com/api/admin/crypto/rescue-backfill \
     -H "x-crypto-admin-secret: $CRYPTO_ADMIN_SECRET" \
     -H "Origin: https://example.com"
   ```
   Repeat until `remaining` reaches zero. `unreadable > 0` means a row the current KEK cannot open; that is an
   earlier problem, not this backfill's, and it will not go away by itself.

The `Origin` in these two commands is not decoration: `app.use("*", csrf())` (worker/index.ts) rejects a POST
without it when the body is a form, plain text or has no Content-Type, which is the case here (a JSON POST
without Origin passes; in the browser, SameSite and the preflight stop it). The rejection comes from the
middleware as a plain-text `403 Forbidden`, without the `{"error":"forbidden"}` the route would return. The
two 403s are easy to confuse in the terminal, and the first guess is always "the secret is wrong".

## The bad day

The full procedure, step by step, lives in the header of `scripts/rescue-encryption.mjs`, on purpose: if this
repository disappears, the script file still carries the instructions.

In short: export `content_keys`, run the script with the private key, put the **new KEK in place before**
applying the SQL, apply it, and check by **opening the app and reading a note**. "The SQL applied" is not
proof.

The rescue key is not used up: it works again on the next bad day.

## The rehearsal

`tests/kekRescue.test.ts` walks the path with synthetic data. Before you trust the rescue, also rehearse it
with a backup of your own in a disposable environment: decrypt the `.enc`, restore it to a local D1, export
`content_keys` from the restored database, run `rescue-encryption.mjs` with the private key, apply the SQL, start
the Worker with the new KEK and read a note through the API.

Two controls separate success from a false positive: the plaintext column must be empty (otherwise the
readable text may have come from it), and a wrong KEK must answer 503 `encrypted_content_unavailable`. Check
shape and count, never print the content, and at the end destroy the plaintext dump and the keys you used.

Repeat it after any change to the encryption, to `0045` or to the envelope format, and whenever the rescue key
changes. The procedure is the one in the header of `scripts/rescue-encryption.mjs`, with step 5 pointing to a
`wrangler dev --persist-to` instead of production.

## Changing the rescue key

Generate a new pair → update `[vars]` → deploy → selftest → run the backfill again. The selection picks up
anyone whose envelope was sealed with an old public key (`rescue_fp` different from the env), so there is no
migration or special step.

## What holds all this up

`tests/kekRescue.test.ts` walks the whole path: the account is born with two envelopes, the KEK disappears
(and the app refuses with 503, as designed), the private key reopens the DEK **in plain Node, outside the
Worker**, re-wraps it with a new key, and the content becomes readable again while the old key stops working.

If that file is deleted or loosened, the rescue goes back to being a promise. A rescue nobody has tried is a
file, not a rescue.

## Verifiable backup of the encrypted file

`npm run backup` encrypts the export before validating it, decrypts the file it produced and restores that copy
into a disposable SQLite (`node:sqlite`), not a D1. It compares the SHA-256 of the original and restored SQL;
a missing required table is a failure. Dumps and the temporary database are removed in `finally`, including on
ordinary failures. If the process or the machine is killed, you still have to inspect the temporary directory.

`npm run backup -- --verify path.sql.enc` repeats the restore without touching production.
`BACKUP_PASSPHRASE_FILE` reads the password from a protected local file; `BACKUP_PASSPHRASE` and a hidden prompt
are also available. `BACKUP_SECONDARY_DIR` creates a second copy and compares the hash; without it, the command
reports that it is missing. Choosing an independent destination is up to the operator. The historical OpenSSL
format is preserved, and a `.json` accompanies each verified backup. Retention is manual: the last ten verified
backups. The backup password does not replace the content and rescue keys; testing the SQL does not prove those
keys can be recovered.
