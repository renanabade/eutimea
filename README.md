# eutimea

Your routine in one place: **Today** brings together the day's habits, tasks, events and classes, and
the **Weekly rhythm** helps you keep up what you want to repeat.

Hosted version: [eutimea.com](https://eutimea.com)

## What it has

- **Today:** what there is to do now, gathered from the other screens.
- **Weekly rhythm:** habits by day of the week, with a streak.
- **Tasks, Calendar, Shopping and Studies** (class timetable, exams and reviews).
- **Sharing** a list with friends, by invitation and acceptance.
- Works offline and syncs later, with server-side content encryption.
- Interface in English, Portuguese, Spanish, German, French and Italian, in light and dark.

## Technology

React 19, TypeScript and TanStack on the client; Hono on Cloudflare Workers; D1 (SQLite) on the
server; Dexie for the encrypted offline replicas; Capacitor on Android and iOS.

## Run it on your computer

You need Node 22 or newer. On Windows, also the Visual C++ Redistributable. No Cloudflare account and
no keys are required.

```bash
npm run setup:local
npm run dev:all
```

Open <http://localhost:5173>. The database is local. Without an email service, confirmation codes are
printed in the terminal. For an account with sample data, run `npm run prototype:seed` while the app
is running.

## Test

```bash
npm run verify
```

Checks formatting and types, runs the tests and makes a development build.

## Host your own

1. Run `npx wrangler d1 create eutimea` and paste the id into `wrangler.toml`.
2. Fill in `wrangler.toml` (domain, email sender) and copy `.env.example` to `.env.production`.
3. Set the secrets with `npx wrangler secret put`. The annotated list is in `.dev.vars.example`.
   Set `CONTENT_KEK` before you accept accounts: without it, content is stored unencrypted. Read
   [docs/ENCRYPTION.md](docs/ENCRYPTION.md).
4. Run `npm run db:apply:remote`, then `npm run deploy`.

The code still mentions `eutimea.com` in links, the privacy policy, the terms and the native apps.
Replace it with your own address and details before opening your version to other people: the published
policy identifies who runs the official version, not yours.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): structural decisions.
- [docs/CONTRACTS.md](docs/CONTRACTS.md): rules that must not break.
- [docs/DATABASE.md](docs/DATABASE.md): migrations and data.
- [docs/ENCRYPTION.md](docs/ENCRYPTION.md): content encryption and key rescue.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to contribute.

## Security

Found a vulnerability? Write to support@eutimea.com instead of opening a public issue.

## License

The code is under [AGPL-3.0](LICENSE): anyone who modifies the app and offers it over a network must
publish their changes. The eutimea name and logo identify the official project and are not covered by
the license; use another name and brand for your version. Third-party fonts and themes keep their own
licenses, in [public/licenses](public/licenses).
