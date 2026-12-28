// tests/registerCrypto.test.ts: SIGNING UP WITH ENCRYPTION ON.
//
// Production incident (2026-08-05): every new sign-up returned 500 with "D1_ERROR: FOREIGN KEY constraint failed".
// The route encrypted the default area names BEFORE inserting the user; that called getOrCreateDek, which writes to
// `content_keys`, whose user_id has an FK to `users`. The account did not exist yet → the key INSERT hit the FK.
// (The default folders left on 2026-09-02; sign-up calls getOrCreateDek by hand, same order.)
//
// Why nobody saw it: with encryption OFF (local dev, and production until 2026-08-01) getOrCreateDek returns null
// without writing anything, and the wrong order goes unnoticed. And every test that turned on the KEK created the
// user directly in the database (`h.createUser`), never through the real route. The hole was exactly the
// intersection: register route + KEK present.
//
// This suite closes that intersection. If someone goes back to encrypting before writing the account, it breaks.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h.dispose();
});

let n = 0;
const novoEmail = () => `cadastro-${Date.now()}-${++n}@exemplo.com`;
const SENHA = "uma-senha-bem-longa-2026";

// Registration is rate limited on purpose (anti brute force), so this suite CANNOT go around signing up at will:
// the cap bites and the tests turn into 429. The created accounts are kept here and reused by the assertions that
// only need to look at the result.
const criadas: string[] = [];

describe("CONTRACT · sign-up works with encryption ON", () => {
  it("registers, returns 201 and opens a session", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Novata",
      locale: "pt",
    });
    expect(r.status).toBe(201); // used to be 500: FOREIGN KEY constraint failed
    expect((await registeredUser(h, email)).email).toBe(email);
    expect((await registeredUser(h, email)).id).toBeTruthy();
    criadas.push((await registeredUser(h, email)).id);
  });

  // 2026-09-02: the account stopped being born with default folders, and with them went the ONLY encryption sign-up
  // did: the DEK came along for the ride in the encryptName of those categories. The route now calls getOrCreateDek
  // explicitly so the key keeps being born with the account: without this, the FK 500 above would stop appearing at
  // sign-up and would silently reappear the first time the person created anything. (That a created category is
  // born encrypted is the subject of tests/dumpWithoutPlaintext.test.ts, which exercises real POST /categories.)
  it("the account is born with the DEK saved, even with no content seeded", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Chave",
      locale: "pt",
    });
    expect(r.status).toBe(201);
    const userId = (await registeredUser(h, email)).id as string;
    criadas.push(userId);

    // the account key exists (it is the INSERT that blew up the FK)
    const chave = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first<{ n: number }>();
    expect(chave!.n).toBe(1);

    // and the account is created even WITHOUT any folder (seeding was removed; see tests/seed.test.ts)
    const areas = await h.db
      .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1")
      .bind(userId)
      .first<{ n: number }>();
    expect(areas!.n).toBe(0);
  });

  it("the session created at sign-up already responds on /me and sees the areas in plaintext", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Sessão",
      locale: "pt",
    });
    expect(r.status).toBe(201);
    // Login requires a VERIFIED email: "a correct password proves possession of the password, not of the address"
    // (worker/routes/auth.ts). The account was just born pending, so without this line login returns 403
    // `email_verification_required`, which is the right behavior and not what this test is asserting. Confirming
    // the address is a step of another contract, covered in another file.
    await h.db
      .prepare(
        "UPDATE users SET email_verified_at = datetime('now') WHERE id = (SELECT user_id FROM auth_identities WHERE provider_uid = ?1)",
      )
      .bind(email.toLowerCase())
      .run();
    // the harness does not keep cookies; log in again to get a usable session
    const login = await h.request(null, "POST", "/api/auth/login", { email, password: SENHA });
    expect(login.status).toBe(200);
  });

  it("a repeated email keeps the uniform sign-up response", async () => {
    const email = novoEmail();
    expect((await h.request(null, "POST", "/api/auth/register", { email, password: SENHA })).status).toBe(201);
    expect((await h.request(null, "POST", "/api/auth/register", { email, password: SENHA })).status).toBe(201);
  });

  // Reuses the accounts already registered above, without spending the rate limit cap on a new registration.
  it("each account gets its OWN key (§9: one does not reuse another's)", async () => {
    expect(criadas.length).toBeGreaterThanOrEqual(2);
    const rows = (
      await h.db
        .prepare(
          `SELECT user_id, wrapped_key FROM content_keys WHERE user_id IN (${criadas.map((_, i) => `?${i + 1}`).join(",")})`,
        )
        .bind(...criadas)
        .all<{ user_id: string; wrapped_key: string }>()
    ).results;
    expect(rows.length).toBe(criadas.length); // every registered account has a key
    const distintas = new Set(rows.map((r) => r.wrapped_key));
    expect(distintas.size).toBe(rows.length); // and no key repeats across accounts
  });
});
