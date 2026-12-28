# Contributing

For large changes, open an issue first so we can agree on the approach.

## Set up

`npm run setup:local` and `npm run dev:all`. Details in the [README](README.md).

## Before you submit

- `npm run format` formats the code (Prettier).
- `npm run verify` must pass; it also checks formatting.
- If you touched persistence, sync or a migration, also run
  `npm run test:d1 -- tests/file.test.ts`, which uses the real D1.
- If you changed a screen, check it at 320px wide, in dark mode, in a long language (German or French)
  and with touch. Nothing may depend on hover alone.
- Write code comments, tests, commits and documentation in English.

## Data

- D1 has no RLS. Identity comes from the session, and every query filters by owner or by explicit
  shared access. Never trust a `user_id` sent by the client.
- Schema changes are additive and compatible with old offline clients. Do not edit a published
  migration; create another one.
- Preserve IDs and the cryptographic context of table, row and field
  ([docs/ENCRYPTION.md](docs/ENCRYPTION.md)).
- Completion uses `source_key` and `src/lib/completion.ts`, not local component state.
- Real data and secrets never go into logs, tests or commits. Use `@example.test` accounts.

## Interface

- Visible text goes through `t()` and changes in all six languages together. What a person writes does not.
- A screen's styles live in its CSS Module; shared controls live in `src/components`.
- Deleting something asks for confirmation in the interface itself, never with the browser's `confirm()`.

## Tests

The suite guards contracts: routes, access between accounts, encryption, migrations, sync and date
rules. Write a test for a rule of that kind or for a defect you reproduced.

By contributing, you agree to license your change under [AGPL-3.0](LICENSE).
