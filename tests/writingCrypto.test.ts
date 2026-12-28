// tests/writingCrypto.test.ts: CONTRACT of the 'server' regime end to end (docs/ENCRYPTION.md, Slice 2) on the
// routes of worker/routes/writing.ts. Real HTTP against the Worker over an ephemeral D1 (same harness as the other
// route tests). Covers exactly what the plan asks:
//   • round trip with CONTENT_KEK (unicode/emoji/long text/empty): the database stores ciphertext, the API returns
//     the original text intact and TRANSPARENT (the response does not reveal it was encrypted).
//   • without CONTENT_KEK: everything in plaintext, nothing breaks.
//   • backfill: converts old rows, is idempotent, does not touch a row already enc=1.
//   • mixed state: one encrypted page and one in plaintext, both come back right.
//   • shared: the MEMBER reads decrypted with the OWNER's DEK; a stranger still gets not_found (§9).
//   • partial PATCH (title only) also encrypts the body that was still in plaintext (the invariant: enc=1 never
//     lies about half of the content still being plaintext).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

describe("cifra 'server' · note_pages ponta a ponta (CONTENT_KEK presente)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  async function rawRow(id: string) {
    return h.db
      .prepare("SELECT title, body, title_enc, body_enc, enc, enc_mode, user_id FROM note_pages WHERE id = ?1")
      .bind(id)
      .first<{
        title: string;
        body: string;
        title_enc: string | null;
        body_enc: string | null;
        enc: number;
        enc_mode: string;
        user_id: string;
      }>();
  }
  async function pageOf(user: TestUser, id: string) {
    const r = await h.request(user.token, "GET", "/api/writing");
    return (r.json.pages as any[]).find((p) => p.id === id);
  }

  it("POST encrypts immediately: the database stores ciphertext, the API returns the plaintext: unicode/emoji/long/empty", async () => {
    const user = await h.createUser("Ana");
    const casos = [
      { title: "Plano do ano", body: "café com açúcar 🍰 — «notas» ção" },
      { title: "", body: "" },
      { title: "Longa", body: "x".repeat(50_000) },
    ];
    for (const { title, body } of casos) {
      const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
      expect(created.status).toBe(201);
      const id = created.json.page.id as string;

      // the POST response already comes decrypted and TRANSPARENT: enc=false, no blobs
      expect(created.json.page.title).toBe(title);
      expect(created.json.page.body).toBe(body);
      expect(created.json.page.enc).toBe(false);
      expect(created.json.page.title_enc).toBeNull();
      expect(created.json.page.body_enc).toBeNull();

      const row = await rawRow(id);
      expect(row!.title, "o claro NUNCA fica gravado").toBe("");
      expect(row!.body).toBe("");
      expect(row!.enc).toBe(1);
      expect(row!.enc_mode).toBe("server");
      if (title.length > 0) expect(row!.title_enc!.startsWith("eutc2.")).toBe(true);
      expect(row!.body_enc!.startsWith("eutc2.")).toBe(true);

      // GET returns the original intact
      const lido = await pageOf(user, id);
      expect(lido.title).toBe(title);
      expect(lido.body).toBe(body);
      expect(lido.enc).toBe(false);
    }
  });

  it("PATCH (plaintext autosave) also encrypts, and decrypts back on GET", async () => {
    const user = await h.createUser("Beto");
    const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "t", body: "b" });
    const id = created.json.page.id as string;

    const patched = await h.request(user.token, "PATCH", `/api/writing/${id}`, { body: "corpo novo, editado" });
    expect(patched.status).toBe(200);
    expect(patched.json.page.body).toBe("corpo novo, editado");
    expect(patched.json.page.enc).toBe(false);

    const row = await rawRow(id);
    expect(row!.body).toBe("");
    expect(row!.body_enc).not.toBeNull();
    expect(row!.enc).toBe(1);
  });

  it("partial PATCH (title only) encrypts the BODY too if it was still plaintext: enc never lies", async () => {
    const user = await h.createUser("Carla");
    // page created BEFORE encryption existed in this account (simulates a backlog): inserted directly, without a
    // DEK
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Original",
      body: "Corpo original",
    });
    const id = created.json.page.id as string;
    // (in this suite encryption is already on, so the creation above already came encrypted. To test the case of an
    // OLD plaintext row inside an account with encryption on, reset it manually)
    await h.db
      .prepare(
        "UPDATE note_pages SET title = 'Original', body = 'Corpo original', title_enc = NULL, body_enc = NULL, enc = 0 WHERE id = ?1",
      )
      .bind(id)
      .run();

    const patched = await h.request(user.token, "PATCH", `/api/writing/${id}`, { title: "Novo título" });
    expect(patched.status).toBe(200);
    expect(patched.json.page.title).toBe("Novo título");
    expect(patched.json.page.body, "corpo não tocado pelo PATCH, mas cifrado junto").toBe("Corpo original");
    expect(patched.json.page.enc).toBe(false); // transparente

    const row = await rawRow(id);
    expect(row!.enc, "a linha inteira virou cifrada, não só o campo tocado").toBe(1);
    expect(row!.title).toBe("");
    expect(row!.body, "o corpo não pode continuar em claro com enc=1").toBe("");
    expect(row!.title_enc).not.toBeNull();
    expect(row!.body_enc).not.toBeNull();
  });

  it("mixed state: one encrypted page and one plaintext (old row), both come back right", async () => {
    const user = await h.createUser("Dora");
    const cifrada = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Cifrada",
      body: "corpo cifrado",
    });
    const idCifrada = cifrada.json.page.id as string;

    // simulates a row from BEFORE this migration existed: plaintext, enc=0
    const claraCriada = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Clara",
      body: "corpo claro",
    });
    const idClara = claraCriada.json.page.id as string;
    await h.db
      .prepare(
        "UPDATE note_pages SET title='Clara', body='corpo claro', title_enc=NULL, body_enc=NULL, enc=0 WHERE id=?1",
      )
      .bind(idClara)
      .run();

    const a = await pageOf(user, idCifrada);
    const b = await pageOf(user, idClara);
    expect(a.title).toBe("Cifrada");
    expect(a.body).toBe("corpo cifrado");
    expect(b.title).toBe("Clara");
    expect(b.body).toBe("corpo claro");

    const rowClara = await rawRow(idClara);
    expect(rowClara!.enc).toBe(0); // nobody has touched it yet: stays plaintext until the backfill
  });

  it("backfill: converts plaintext rows, is IDEMPOTENT, and does not touch a row already enc=1", async () => {
    const user = await h.createUser("Elis");
    // 3 "old" pages in plaintext
    const ids: string[] = [];
    for (const [title, body] of [
      ["Um", "um corpo"],
      ["Dois", "dois corpo"],
      ["Três", "três côrpo"],
    ] as const) {
      const r = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
      ids.push(r.json.page.id as string);
    }
    // reset to simulate pre-encryption (enc=0): all 3
    for (const id of ids) {
      await h.db.prepare("UPDATE note_pages SET title_enc=NULL, body_enc=NULL, enc=0 WHERE id=?1").bind(id).run();
    }
    // sets the plaintext back (since titles/bodies were cleared on encrypted creation)
    await h.db.prepare("UPDATE note_pages SET title='Um', body='um corpo' WHERE id=?1").bind(ids[0]).run();
    await h.db.prepare("UPDATE note_pages SET title='Dois', body='dois corpo' WHERE id=?1").bind(ids[1]).run();
    await h.db.prepare("UPDATE note_pages SET title='Três', body='três côrpo' WHERE id=?1").bind(ids[2]).run();

    const first = await h.request(user.token, "POST", "/api/writing/enc/backfill");
    expect(first.status).toBe(200);
    expect(first.json.converted).toBe(3);
    expect(first.json.remaining).toBe(0);

    for (const [i, id] of ids.entries()) {
      const row = await rawRow(id);
      expect(row!.enc).toBe(1);
      expect(row!.enc_mode).toBe("server");
      expect(row!.title).toBe("");
      const lido = await pageOf(user, id);
      expect(lido.title).toBe(["Um", "Dois", "Três"][i]);
    }

    // idempotent: running again changes nothing and breaks nothing (the WHERE enc=0 guard finds nobody)
    const second = await h.request(user.token, "POST", "/api/writing/enc/backfill");
    expect(second.status).toBe(200);
    expect(second.json.converted).toBe(0);
    expect(second.json.remaining).toBe(0);
  });

  it("§9 shared: the MEMBER reads the OWNER's page decrypted (owner's DEK); a stranger still gets not_found", async () => {
    const dono = await h.createUser("Dono");
    const membro = await h.createUser("Membro");
    const estranho = await h.createUser("Estranho");

    const pasta = await h.request(dono.token, "POST", "/api/writing", { kind: "folder", title: "Pasta" });
    const pastaId = pasta.json.page.id as string;
    const pagina = await h.request(dono.token, "POST", "/api/writing", {
      kind: "page",
      title: "Segredo do dono",
      body: "só o dono devia ter a DEK disto",
      parent_id: pastaId,
    });
    const paginaId = pagina.json.page.id as string;

    // confirms it really encrypted (otherwise the test proves nothing)
    const row = await rawRow(paginaId);
    expect(row!.enc).toBe(1);
    expect(row!.user_id).toBe(dono.id);

    const invite = await h.request(dono.token, "POST", `/api/writing/${pastaId}/invite`);
    const token = invite.json.token as string;

    // the invitation preview (logged-out screen of /invite/:token) also decrypts, otherwise it would show a blank
    // FOLDER title to someone who has not even joined (worker/routes/share.ts)
    const preview = await h.request(null, "GET", `/api/invite-preview/${token}`);
    expect(preview.status).toBe(200);
    expect(preview.json.invite.title).toBe("Pasta");

    const accept = await h.request(membro.token, "POST", `/api/invites/${token}/accept`);
    expect(accept.status).toBe(201);

    const vistoPeloMembro = await pageOf(membro, paginaId);
    expect(vistoPeloMembro, "o membro enxerga a página do galho").toBeTruthy();
    expect(vistoPeloMembro.title, "decifrado com a DEK do DONO, não a do membro").toBe("Segredo do dono");
    expect(vistoPeloMembro.body).toBe("só o dono devia ter a DEK disto");

    // a stranger does not see the page, not even indirectly
    const listaEstranho = await h.request(estranho.token, "GET", "/api/writing");
    expect((listaEstranho.json.pages as any[]).some((p) => p.id === paginaId)).toBe(false);
    const patchEstranho = await h.request(estranho.token, "PATCH", `/api/writing/${paginaId}`, { title: "invasão" });
    expect(patchEstranho.status).toBe(404);
  });
});

describe("'server' encryption · WITHOUT CONTENT_KEK (local dev without the secret)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  }); // no envOverrides: CONTENT_KEK absent
  afterAll(async () => {
    await h.dispose();
  });

  it("everything in plaintext: nothing breaks, nothing encrypts", async () => {
    const user = await h.createUser("SemKek");
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Claro",
      body: "sem cifra nenhuma",
    });
    expect(created.status).toBe(201);
    expect(created.json.page.title).toBe("Claro");
    expect(created.json.page.enc).toBe(false);

    const row = await h.db
      .prepare("SELECT title, body, enc, title_enc FROM note_pages WHERE id = ?1")
      .bind(created.json.page.id)
      .first<any>();
    expect(row.title).toBe("Claro");
    expect(row.body).toBe("sem cifra nenhuma");
    expect(row.enc).toBe(0);
    expect(row.title_enc).toBeNull();

    const patched = await h.request(user.token, "PATCH", `/api/writing/${created.json.page.id}`, {
      body: "editado em claro",
    });
    expect(patched.status).toBe(200);
    expect(patched.json.page.body).toBe("editado em claro");

    const backfill = await h.request(user.token, "POST", "/api/writing/enc/backfill");
    expect(backfill.status).toBe(422);
    expect(backfill.json.error).toBe("encryption_disabled");
  });
});
