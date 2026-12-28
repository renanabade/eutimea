// tests/cryptoState.test.ts: Failure A (persistent encryption state, migrations/0024) and Failure B (loud failure
// instead of an empty field) from the pre-production security review (docs/ENCRYPTION.md).
//
// Covers exactly what this round's brief requires as mandatory tests:
//   • 'off' + KEK absent: legacy behavior intact (dev without the secret keeps working).
//   • 'active' + KEK absent: read returns 503 `encrypted_content_unavailable`; WRITE is refused (new AND over an
//     already encrypted row); no new plaintext row appears in the database.
//   • the 'off' → 'active' transition works through the protected admin route (secret + timing-safe); 'active' →
//     'off' exists by no route nor any code effect.
//   • the activation route refuses without the right secret and refuses to turn on without CONTENT_KEK configured.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { __resetCryptoCachesForTests, ContentCryptoUnavailableError } from "../worker/lib/contentCrypto";
import { decryptPlannerText, type PlannerTextRow } from "../worker/lib/sourceCrypto";

const KEK = randomBytes(32).toString("base64");
const ADMIN_SECRET = `segredo-de-teste-${randomBytes(8).toString("hex")}`;

// worker/middleware/ratelimit.ts counts per IP (CF-Connecting-IP; "local" when absent): without a distinct IP per
// describe, all calls in this FILE would fall in the same "local" bucket (the in-memory limiter is module-level,
// survives across describes/harnesses in the same process) and would blow the 10/5min ceiling just by running the
// suite. A synthetic IP per describe isolates each group, as we would expect from real operators hitting from
// different machines.
const adminHeaders = (secret: string, ip: string) => ({ "x-crypto-admin-secret": secret, "CF-Connecting-IP": ip });

describe("encryption state · 'off' + KEK absent (legacy intact)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness(); // no CONTENT_KEK, no CRYPTO_ADMIN_SECRET: pure local dev
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("writes and reads in plaintext normally: nothing changes for whoever turned nothing on", async () => {
    const user = await h.createUser("Legado");
    const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "T", body: "B" });
    expect(created.status).toBe(201);
    expect(created.json.page.title).toBe("T");
    expect(created.json.page.enc).toBe(false);

    const row = await h.db
      .prepare("SELECT title, enc FROM note_pages WHERE id = ?1")
      .bind(created.json.page.id)
      .first<{ title: string; enc: number }>();
    expect(row!.title).toBe("T");
    expect(row!.enc).toBe(0);
  });

  it("the activation route refuses: without CONTENT_KEK, not even the right secret turns anything on", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders("qualquer-coisa", "10.0.0.1"),
    );
    // without CRYPTO_ADMIN_SECRET configured in this environment, the route NEVER authorizes (fail-closed): 403
    // before even checking the KEK.
    expect(res.status).toBe(403);
  });
});

describe("encryption state · admin activation route (protection)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("GET /admin/crypto/state without the secret is refused", async () => {
    const res = await h.request(null, "GET", "/api/admin/crypto/state", undefined, { "CF-Connecting-IP": "10.0.0.2" });
    expect(res.status).toBe(403);
  });

  it("GET /admin/crypto/state with a WRONG secret is refused", async () => {
    const res = await h.request(
      null,
      "GET",
      "/api/admin/crypto/state",
      undefined,
      adminHeaders("chave-errada", "10.0.0.2"),
    );
    expect(res.status).toBe(403);
  });

  it("GET /admin/crypto/state with the RIGHT secret returns 'off' (initial state)", async () => {
    const res = await h.request(
      null,
      "GET",
      "/api/admin/crypto/state",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(res.status).toBe(200);
    expect(res.json.state).toBe("off");
    expect(res.json.content_kek_present).toBe(true);
  });

  it("POST /admin/crypto/activate without the right secret is refused: state stays 'off'", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders("chave-errada", "10.0.0.2"),
    );
    expect(res.status).toBe(403);
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("off");
  });

  it("POST /admin/crypto/activate with the right secret turns on 'active', and is idempotent", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(res.status).toBe(200);
    expect(res.json.state).toBe("active");

    const state = await h.db
      .prepare("SELECT state, activated_at FROM app_crypto_state WHERE id = 1")
      .first<{ state: string; activated_at: string }>();
    expect(state!.state).toBe("active");
    expect(state!.activated_at).not.toBeNull();

    // calling again does not break or regress: stays 'active' (the transition is one-way)
    const again = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(again.status).toBe(200);
    expect(again.json.state).toBe("active");
  });

  it("there is no route to deactivate: 'active' → 'off' does not happen over any HTTP", async () => {
    // no route of this kind exists anywhere in the app; falls into the generic /api/* 404
    const attempts = [
      await h.request(null, "POST", "/api/admin/crypto/deactivate", undefined, adminHeaders(ADMIN_SECRET, "10.0.0.2")),
      await h.request(null, "PUT", "/api/admin/crypto/state", { state: "off" }, adminHeaders(ADMIN_SECRET, "10.0.0.2")),
      await h.request(
        null,
        "POST",
        "/api/admin/crypto/activate",
        { state: "off" },
        adminHeaders(ADMIN_SECRET, "10.0.0.2"),
      ),
    ];
    expect(attempts[0]!.status).toBe(404);
    expect(attempts[1]!.status).toBe(404);
    // the 3rd calls the real activate route (which only knows how to turn on): sending {state:"off"} in the body
    // has no effect (the route does not even read the body); confirms the state stays 'active'.
    expect(attempts[2]!.status).toBe(200);
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("active");
  });
});

describe("encryption state · activating WITHOUT CONTENT_KEK configured is refused", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CRYPTO_ADMIN_SECRET: ADMIN_SECRET }); // admin secret, but NO KEK
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("422 content_kek_missing: activating without a key would brick the account at once", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.3"),
    );
    expect(res.status).toBe(422);
    expect(res.json.error).toBe("content_kek_missing");
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("off");
  });
});

describe("encryption state · 'active' + KEK absent (fails closed, the most important of this round)", () => {
  let h: Harness;
  let user: TestUser;
  let pageId: string;

  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });

    const activate = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.4"),
    );
    expect(activate.status).toBe(200);
    expect(activate.json.state).toBe("active");

    user = await h.createUser("AtivaSemChaveDepois");
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Antes",
      body: "de sumir a chave",
    });
    expect(created.status).toBe(201);
    pageId = created.json.page.id as string;
    const row = await h.db.prepare("SELECT enc FROM note_pages WHERE id = ?1").bind(pageId).first<{ enc: number }>();
    expect(row!.enc, "confirma que cifrou de verdade antes da chave sumir").toBe(1);

    // simulates "new deploy without the secret": a new isolate would have no cache. The calls below use
    // requestWithEnv (CONTENT_KEK absent): without resetting the cache, the dek already resolved for this user
    // would stay in memory and mask exactly the scenario this test proves.
    __resetCryptoCachesForTests();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("reads fail loudly: 503 encrypted_content_unavailable, NEVER an empty field", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "GET", "/api/writing");
    expect(res.status).toBe(503);
    expect(res.json.error).toBe("encrypted_content_unavailable");
  });

  it("NEW writes are refused: no plaintext row appears in the database", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Tentativa sem chave",
      body: "não pode virar claro",
    });
    expect(res.status).toBe(503);
    expect(res.json.error).toBe("encrypted_content_unavailable");

    const leaked = await h.db
      .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE title = ?1")
      .bind("Tentativa sem chave")
      .first<{ n: number }>();
    expect(leaked!.n, "nenhuma linha em claro com este título deve existir").toBe(0);
  });

  it("writing over an ALREADY ENCRYPTED row is also refused: does not overwrite with plaintext", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "PATCH", `/api/writing/${pageId}`, {
      title: "Sobrescrita indevida",
    });
    expect(res.status).toBe(503);

    const row = await h.db
      .prepare("SELECT title, enc FROM note_pages WHERE id = ?1")
      .bind(pageId)
      .first<{ title: string; enc: number }>();
    expect(row!.title, "coluna clara não pode ter recebido nada").toBe("");
    expect(row!.enc, "continua marcada como cifrada").toBe(1);
  });

  it("a NEW user (never had a DEK) is also blocked: 'active' applies so no account escapes", async () => {
    const newUser = await h.createUser("NuncaTeveChave");
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, newUser.token, "POST", "/api/writing", {
      kind: "page",
      title: "Não pode nascer claro",
      body: "x",
    });
    expect(res.status).toBe(503);
    const row = await h.db
      .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1")
      .bind(newUser.id)
      .first<{ n: number }>();
    expect(row!.n, "nenhuma linha criada pra esta conta").toBe(0);
    const key = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1")
      .bind(newUser.id)
      .first<{ n: number }>();
    expect(key!.n, "nem uma DEK deveria ter sido criada").toBe(0);
  });

  it("with the KEK back, everything stays readable: the keyless attempt corrupted nothing", async () => {
    const res = await h.request(user.token, "GET", "/api/writing"); // original harness, KEK present
    expect(res.status).toBe(200);
    const page = (res.json.pages as any[]).find((p) => p.id === pageId);
    expect(page.title).toBe("Antes");
    expect(page.body).toBe("de sumir a chave");
  });
});

// SENTINEL (2026-08-25): the refusal of the lower layer cannot be undone by a reader.
//
// `getOrCreateDek()` throws ContentCryptoUnavailableError on purpose and worker/index.ts turns it into 503. But
// `decryptPlannerText()` called getOrCreateDek INSIDE a `try { … } catch { return {} }`: the catch swallowed the
// refusal and returned `{}`. Visible effect: the subject came back WITHOUT A NAME, because `label` lives in the
// encrypted sidecar (splitPlannerConfig). Indistinguishable from a subject that never had a name: an encryption
// failure turning into an apparently valid product state.
//
// WHY THIS TEST IS DIRECT ON THE FUNCTION, not on a route. The first version hit GET /api/sources and passed GREEN
// even with the bug present, because the route decrypts the source TITLE before reaching the sidecar, and
// `decryptTitle` never had a try: it already throws and the route already returns 503. The test measured the right
// sibling for the wrong reason. Any sentinel for this defect must isolate the function, otherwise it proves the
// neighbor.
describe("encryption state · the config sidecar cannot swallow the refusal (regression)", () => {
  let h: Harness;
  let user: TestUser;
  let row: PlannerTextRow;

  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });

    const activate = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.5"),
    );
    expect(activate.status).toBe(200);

    user = await h.createUser("SidecarSemChave");
    const created = await h.request(user.token, "POST", "/api/sources", { type: "planner", title: "Estudos" });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;

    // the subject's `label` is personal expression: splitPlannerConfig takes it out of config_json and sends it to
    // the encrypted sidecar. `key` and `color` are structure and stay in plaintext.
    const added = await h.request(user.token, "PATCH", `/api/sources/${sourceId}/planner-config`, {
      op: "add_discipline",
      discipline: { key: "calc2", label: "Cálculo II", color: "#8AA1C6" },
    });
    expect(added.status).toBe(200);

    row = (await h.db
      .prepare(
        "SELECT id, user_id, planner_conv, planner_enc, planner_text_json, planner_text_enc FROM sources WHERE id = ?1",
      )
      .bind(sourceId)
      .first<PlannerTextRow>())!;
    expect(row.planner_enc, "confirma que o sidecar cifrou antes da chave sumir").toBe(1);

    __resetCryptoCachesForTests();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("KEK absent: THROWS, never returns {} (the subject coming back without a name)", async () => {
    const semChave = { CONTENT_KEK: undefined } as unknown as Parameters<typeof decryptPlannerText>[1];
    await expect(
      decryptPlannerText(h.db, semChave, "sources", row),
      "engolir a recusa devolveria {} e a matéria voltaria anônima",
    ).rejects.toBeInstanceOf(ContentCryptoUnavailableError);
  });

  it("with the KEK present, the subject's name comes back: the refusal is not a catch-all", async () => {
    const comChave = { CONTENT_KEK: KEK } as unknown as Parameters<typeof decryptPlannerText>[1];
    const text = await decryptPlannerText(h.db, comChave, "sources", row);
    expect(text.disciplines?.calc2?.label).toBe("Cálculo II");
  });
});
