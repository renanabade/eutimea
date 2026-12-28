// tests/share.test.ts — CONTRATO do compartilhamento de fonte entre contas (fase 1).
//
// A razão de existir deste passo: provar o CONTRATO §9 (D1 não tem row-level security; o
// escopo é do código) no mundo compartilhado. Cada teste fala HTTP de verdade com o Worker
// sobre um D1 efêmero (tests/helpers/worker.ts): middleware de auth + sourceAccess + queries
// exatamente como em produção. Regra de ouro: quem não tem acesso recebe NOT FOUND — a fonte
// alheia nunca vaza conteúdo nem sequer confirma que existe.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

// --- helpers de fluxo ----------------------------------------------------------------
async function newList(owner: TestUser, title = "Compras") {
  const r = await h.request(owner.token, "POST", "/api/sources", { type: "list", title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
async function invite(ownerToken: string, sid: string) {
  return h.request(ownerToken, "POST", `/api/sources/${sid}/invite`);
}
async function accept(token: string, inviteToken: string) {
  return h.request(token, "POST", `/api/invites/${inviteToken}/accept`);
}
async function getSources(token: string) {
  const r = await h.request(token, "GET", "/api/sources?include_retired=1");
  expect(r.status).toBe(200);
  return r.json.sources as any[];
}
function findSource(sources: any[], sid: string) {
  return sources.find((s) => s.id === sid);
}
// list = granularidade 'date' → chave `${sourceId}|${data}|${itemId}` (shared/keys.ts).
const doneKey = (sid: string, itemId: string, date = "2026-07-06") => `${sid}|${date}|${itemId}`;

/** Monta dono + lista compartilhada + 1 membro já dentro. Devolve os ids/tokens. */
async function sharedFixture() {
  const owner = await h.createUser("Dona");
  const member = await h.createUser("Convidado");
  const sid = await newList(owner);
  const inv = await invite(owner.token, sid);
  expect(inv.status).toBe(201);
  const joined = await accept(member.token, inv.json.token);
  expect(joined.status).toBe(201);
  return { owner, member, sid, token: inv.json.token as string };
}

// =====================================================================================
describe("§9 · não-membro nunca vê nem toca a fonte compartilhada de outro", () => {
  it("fonte e itens de A são invisíveis a um estranho C (not_found, sem vazar)", async () => {
    const { sid } = await sharedFixture();
    const stranger = await h.createUser("Estranho");

    // não aparece na lista dele
    expect(findSource(await getSources(stranger.token), sid)).toBeUndefined();
    // não consegue ler membros, adicionar item, nem marcar
    expect((await h.request(stranger.token, "GET", `/api/sources/${sid}/members`)).status).toBe(404);
    expect((await h.request(stranger.token, "POST", `/api/sources/${sid}/items`, { title: "x" })).status).toBe(404);
    expect(
      (await h.request(stranger.token, "POST", "/api/completion/toggle", { source_key: doneKey(sid, "i"), done: true }))
        .status,
    ).toBe(404);
  });

  it("fontes NÃO compartilhadas continuam invisíveis entre contas", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const privado = await newList(a, "Diário privado");
    await h.request(a.token, "POST", `/api/sources/${privado}/items`, { title: "segredo" });

    // B não vê a fonte de A e não alcança seus itens/marcas
    expect(findSource(await getSources(b.token), privado)).toBeUndefined();
    expect((await h.request(b.token, "PATCH", `/api/sources/${privado}`, { title: "hack" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/sources/${privado}`)).status).toBe(404);
    // A segue vendo a sua, sem shared_role (não é compartilhada)
    const mine = findSource(await getSources(a.token), privado);
    expect(mine).toBeDefined();
    expect(mine.shared_role).toBeUndefined();
  });
});

// =====================================================================================
describe("membro · enxerga a fonte e faz CRUD de item + marca", () => {
  it("vê a fonte compartilhada (shared_role=member, user_id=dono) e seus itens", async () => {
    const { owner, member, sid } = await sharedFixture();
    await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "leite" });

    const src = findSource(await getSources(member.token), sid);
    expect(src).toBeDefined();
    expect(src.shared_role).toBe("member");
    expect(src.user_id).toBe(owner.id); // a fonte é da casa: dono continua o dono
    expect(src.items.map((i: any) => i.title)).toContain("leite");
  });

  it("adiciona, edita e apaga item na fonte compartilhada", async () => {
    const { member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "pão" });
    expect(add.status).toBe(201);
    const itemId = add.json.item.id;

    const patch = await h.request(member.token, "PATCH", `/api/sources/${sid}/items/${itemId}`, {
      title: "pão integral",
    });
    expect(patch.status).toBe(200);
    expect(patch.json.item.title).toBe("pão integral");

    const del = await h.request(member.token, "DELETE", `/api/sources/${sid}/items/${itemId}`);
    expect(del.status).toBe(200);
    const src = findSource(await getSources(member.token), sid);
    expect(src.items.find((i: any) => i.id === itemId)).toBeUndefined();
  });

  it("marca e desmarca; a marca é estado COMUM (dono desmarca o que o membro marcou)", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "ovos" });
    const key = doneKey(sid, add.json.item.id);

    // membro marca
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);
    // dono vê marcado
    let done = await h.request(owner.token, "GET", "/api/completion");
    expect(done.json.done_keys).toContain(key);
    // dono desmarca a marca do membro (estado compartilhado)
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(200);
    done = await h.request(member.token, "GET", "/api/completion");
    expect(done.json.done_keys).not.toContain(key);
  });
});

// =====================================================================================
describe("quem marcou · o autor da marca é exposto (id) na fonte compartilhada", () => {
  it("done_keys.authors[key] = quem marcou por último; some em fonte pessoal", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "café" });
    const key = doneKey(sid, add.json.item.id);
    await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true });

    // dono e membro veem o AUTOR (o membro)
    const asOwner = await h.request(owner.token, "GET", "/api/completion");
    const asMember = await h.request(member.token, "GET", "/api/completion");
    expect(asOwner.json.authors[key]).toBe(member.id);
    expect(asMember.json.authors[key]).toBe(member.id);

    // fonte PESSOAL do dono: marca não expõe autor (é sempre ele mesmo)
    const personal = await newList(owner, "Só minha");
    const pAdd = await h.request(owner.token, "POST", `/api/sources/${personal}/items`, { title: "z" });
    const pKey = doneKey(personal, pAdd.json.item.id);
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: pKey, done: true });
    const after = await h.request(owner.token, "GET", "/api/completion");
    expect(after.json.done_keys).toContain(pKey);
    expect(after.json.authors[pKey]).toBeUndefined();
  });
});

// =====================================================================================
describe("papéis · o que o membro NÃO pode", () => {
  it("não apaga a fonte, não renomeia/reconfigura, não gerencia o link", async () => {
    const { member, sid } = await sharedFixture();
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}`)).status).toBe(404);
    expect((await h.request(member.token, "PATCH", `/api/sources/${sid}`, { title: "Renomeada" })).status).toBe(404);
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/invite`)).status).toBe(404);
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}/invite`)).status).toBe(404);
  });

  it("não remove OUTRO membro (só o dono gerencia); só pode sair sozinho", async () => {
    const { owner, member, sid } = await sharedFixture();
    const other = await h.createUser("Outro");
    const inv = await invite(owner.token, sid);
    await accept(other.token, inv.json.token);

    // membro tentando remover o 'other' → not_found
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}/members/${other.id}`)).status).toBe(404);
    // 'other' segue com acesso
    expect(findSource(await getSources(other.token), sid)).toBeDefined();
  });

  it("não vira dono: a fonte continua com user_id do dono mesmo após o membro mexer", async () => {
    const { owner, member, sid } = await sharedFixture();
    await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "mexe" });
    const row = await h.db.prepare("SELECT user_id FROM sources WHERE id = ?1").bind(sid).first<{ user_id: string }>();
    expect(row!.user_id).toBe(owner.id);
  });
});

// =====================================================================================
describe("created_by · autoria do item", () => {
  it("item criado por membro grava created_by=membro e user_id=dono", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "manteiga" });
    expect(add.json.item.created_by).toBe(member.id);
    expect(add.json.item.user_id).toBe(owner.id);

    // confirmado no banco
    const row = await h.db
      .prepare("SELECT user_id, created_by FROM source_items WHERE id = ?1")
      .bind(add.json.item.id)
      .first<{ user_id: string; created_by: string }>();
    expect(row!.user_id).toBe(owner.id);
    expect(row!.created_by).toBe(member.id);
  });
});

// =====================================================================================
describe("membro removido perde acesso NA HORA", () => {
  it("dono remove o membro → próxima query do removido é not_found", async () => {
    const { owner, member, sid } = await sharedFixture();
    // antes: enxerga
    expect(findSource(await getSources(member.token), sid)).toBeDefined();

    const removed = await h.request(owner.token, "DELETE", `/api/sources/${sid}/members/${member.id}`);
    expect(removed.status).toBe(200);

    // depois: sumiu da lista e toda ação vira not_found
    expect(findSource(await getSources(member.token), sid)).toBeUndefined();
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "x" })).status).toBe(404);
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: doneKey(sid, "i"), done: true }))
        .status,
    ).toBe(404);
  });

  it("membro sai sozinho (self-leave) e perde acesso", async () => {
    const { member, sid } = await sharedFixture();
    const left = await h.request(member.token, "DELETE", `/api/sources/${sid}/members/${member.id}`);
    expect(left.status).toBe(200);
    expect(findSource(await getSources(member.token), sid)).toBeUndefined();
  });
});

// =====================================================================================
describe("convite · token controla a entrada", () => {
  it("token válido adiciona; aceitar de novo é idempotente (não duplica)", async () => {
    const owner = await h.createUser("Anfitriã");
    const guest = await h.createUser("Visita");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);

    const first = await accept(guest.token, inv.json.token);
    expect(first.status).toBe(201);
    expect(first.json.joined).toBe(true);
    const again = await accept(guest.token, inv.json.token);
    expect(again.json.joined).toBe(false); // idempotente

    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1 AND user_id = ?2")
      .bind(sid, guest.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("dois aceites concorrentes da mesma pessoa retornam criação e no-op, sem 500", async () => {
    const owner = await h.createUser("Anfitriã concorrente");
    const guest = await h.createUser("Visita concorrente");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);

    const results = await Promise.all([accept(guest.token, inv.json.token), accept(guest.token, inv.json.token)]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results.map((result) => result.json.joined).sort()).toEqual([false, true]);
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1 AND user_id = ?2")
      .bind(sid, guest.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("token expirado → recusa (invite_invalid)", async () => {
    const owner = await h.createUser("O");
    const guest = await h.createUser("G");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    // envelhece o convite direto no banco
    await h.db
      .prepare("UPDATE share_invites SET expires_at = ?2 WHERE token = ?1")
      .bind(inv.json.token, "2000-01-01T00:00:00.000Z")
      .run();

    const r = await accept(guest.token, inv.json.token);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });

  it("link revogado → recusa; recriar revoga o anterior (1 link vivo por fonte)", async () => {
    const owner = await h.createUser("O2");
    const guest = await h.createUser("G2");
    const sid = await newList(owner);
    const inv1 = await invite(owner.token, sid);

    // recriar: o token antigo morre
    const inv2 = await invite(owner.token, sid);
    expect(inv2.json.token).not.toBe(inv1.json.token);
    expect((await accept(guest.token, inv1.json.token)).status).toBe(404);

    // revogar o atual: também recusa
    expect((await h.request(owner.token, "DELETE", `/api/sources/${sid}/invite`)).status).toBe(200);
    expect((await accept(guest.token, inv2.json.token)).status).toBe(404);
    const live = await h.db
      .prepare("SELECT COUNT(*) AS n FROM share_invites WHERE source_id = ?1")
      .bind(sid)
      .first<{ n: number }>();
    expect(live!.n).toBe(0);
  });

  it("sem token válido não dá pra se auto-adicionar a fonte alheia", async () => {
    const owner = await h.createUser("Dono3");
    const intruso = await h.createUser("Intruso");
    const sid = await newList(owner);
    // token inventado
    expect((await accept(intruso.token, "tokeninventado0000000000000000000000")).status).toBe(404);
    // e continua sem acesso
    expect(findSource(await getSources(intruso.token), sid)).toBeUndefined();
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(sid)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("só tipo compartilhável gera link (fase 1: 'list' e 'shopping'); outros → not_shareable", async () => {
    const owner = await h.createUser("Dono4");

    // 'shopping' (lista de compras) gera link — foi somado aos SHAREABLE_TYPES na fase 1.
    const shop = await h.request(owner.token, "POST", "/api/sources", { type: "shopping", title: "Mercado" });
    const shopInv = await h.request(owner.token, "POST", `/api/sources/${shop.json.source.id}/invite`);
    expect(shopInv.status).toBe(201);
    expect(typeof shopInv.json.token).toBe("string");

    // só rhythm e picker recusam com not_shareable — singletons pessoais (esqueleto do dia / pool do Agora).
    for (const type of ["rhythm", "picker"] as const) {
      const r = await h.request(owner.token, "POST", "/api/sources", { type, title: `X-${type}` });
      const inv = await h.request(owner.token, "POST", `/api/sources/${r.json.source.id}/invite`);
      expect(inv.status).toBe(422);
      expect(inv.json.error).toBe("not_shareable");
    }
  });

  it("aceitar/prever convite exige sessão (fecha o growth loop)", async () => {
    const owner = await h.createUser("Dono5");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    expect((await h.request(null, "POST", `/api/invites/${inv.json.token}/accept`)).status).toBe(401);
    expect((await h.request(null, "GET", `/api/invites/${inv.json.token}`)).status).toBe(401);
  });
});

// =====================================================================================
describe("convite · prévia PÚBLICA valida o token antes do cadastro (achado #24)", () => {
  it("token válido SEM sessão → nome da lista + quem convida (nunca e-mail)", async () => {
    const owner = await h.createUser("Anfitriã");
    const sid = await newList(owner, "Feira da semana");
    const inv = await invite(owner.token, sid);

    // deslogado (token null): a prévia pública responde 200 com o dado do convite
    const r = await h.request(null, "GET", `/api/invite-preview/${inv.json.token}`);
    expect(r.status).toBe(200);
    expect(r.json.invite.title).toBe("Feira da semana"); // nome da lista, verbatim
    expect(r.json.invite.owner_name).toBe("Anfitriã"); // display_name de quem convida
    // privacidade: NUNCA expõe e-mail nem id
    expect(JSON.stringify(r.json)).not.toContain("@");
    expect(r.json.invite.source_id).toBeUndefined();
  });

  it("token forjado → invite_invalid (deslogado não vira funil de cadastro)", async () => {
    const r = await h.request(null, "GET", "/api/invite-preview/tokeninventado000000000000000000");
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });

  it("token expirado → invite_invalid", async () => {
    const owner = await h.createUser("O6");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    await h.db
      .prepare("UPDATE share_invites SET expires_at = ?2 WHERE token = ?1")
      .bind(inv.json.token, "2000-01-01T00:00:00.000Z")
      .run();
    const r = await h.request(null, "GET", `/api/invite-preview/${inv.json.token}`);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });
});

// =====================================================================================
describe("membros · lista expõe nome, nunca e-mail", () => {
  it("dono e membro aparecem com display_name e papel; me marca o próprio", async () => {
    const { owner, member, sid } = await sharedFixture();
    const r = await h.request(member.token, "GET", `/api/sources/${sid}/members`);
    expect(r.status).toBe(200);
    const members = r.json.members as any[];
    const ownerRow = members.find((m) => m.user_id === owner.id);
    const memberRow = members.find((m) => m.user_id === member.id);
    expect(ownerRow.role).toBe("owner");
    expect(memberRow.role).toBe("editor");
    expect(memberRow.me).toBe(true);
    // privacidade: nenhum campo de e-mail
    for (const m of members) expect(m).not.toHaveProperty("email");
    expect(ownerRow.name).toBe("Dona");
  });
});

// A CASA (cycle) compartilhada — o pedido do casal que divide a casa: ambos veem e marcam a mesma
// rotina. A camada de acesso é a MESMA da lista (sourceAccess), então provamos o contrato p/ cycle.
describe("Casa (cycle) compartilhada · o casal divide a rotina da casa", () => {
  async function newCycle(owner: TestUser) {
    const r = await h.request(owner.token, "POST", "/api/sources", {
      type: "cycle",
      title: "A casa",
      config: { cycle_weeks: 4 },
    });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, {
      title: "Louça",
      payload: { freq: "diaria", dow: [] },
    });
    expect(it.status).toBe(201);
    return { sid, itemId: it.json.item.id as string };
  }

  it("dono compartilha a Casa; membro entra, VÊ os itens e marca — os dois veem a marca", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Namorada");
    const { sid, itemId } = await newCycle(owner);
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);

    // o membro vê a Casa e o item (via source_members)
    const shared = findSource(await getSources(member.token), sid);
    expect(shared).toBeTruthy();
    expect(shared.items.some((i: any) => i.id === itemId)).toBe(true);

    // o membro marca "Louça" hoje; a marca vale pros DOIS (mesma source_key, sourceAccess)
    const key = doneKey(sid, itemId);
    const mark = await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(mark.status).toBe(200);
    for (const tok of [owner.token, member.token]) {
      const done = await h.request(tok, "GET", "/api/completion?scope_prefix=");
      expect(done.json.done_keys as string[]).toContain(key);
    }
  });

  it("§9 · um estranho não vê nem marca a Casa compartilhada de outro", async () => {
    const owner = await h.createUser("Dono");
    const stranger = await h.createUser("Estranho");
    const { sid, itemId } = await newCycle(owner);
    await invite(owner.token, sid); // compartilhada, mas o estranho não é membro

    // não aparece nas fontes do estranho
    expect(findSource(await getSources(stranger.token), sid)).toBeFalsy();
    // e marcar cai em not_found (nunca confirma que existe)
    const mark = await h.request(stranger.token, "POST", "/api/completion/toggle", {
      source_key: doneKey(sid, itemId),
      done: true,
    });
    expect(mark.status).toBe(404);
  });
});

// Tipos POR-ITEM compartilháveis (planner/reading_list/workout) + item_flags como estado COMUM.
// A flag (reading "relendo", carga do treino) deixou de ser owner-only (migration 0010 + sourceAccess).
describe("compartilhar por-item · planner/reading_list/workout + flags comuns", () => {
  async function newShared(owner: TestUser, member: TestUser, type: string, title: string) {
    const r = await h.request(owner.token, "POST", "/api/sources", { type, title });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);
    return sid;
  }

  it("planner, reading_list, workout e tasks são compartilháveis (o convite passa)", async () => {
    const owner = await h.createUser("Dono");
    for (const type of ["planner", "reading_list", "workout", "tasks"]) {
      const r = await h.request(owner.token, "POST", "/api/sources", { type, title: "X" });
      const inv = await invite(owner.token, r.json.source.id);
      expect(inv.status, `${type} deveria ser compartilhável`).toBe(201);
    }
  });

  it("membro SETA e LÊ uma flag comum (reading 'relendo'); o dono vê; estranho não", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const stranger = await h.createUser("Estranho");
    const sid = await newShared(owner, member, "reading_list", "Estante");
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Duna", kind: "book" });
    const itemId = it.json.item.id as string;
    const key = `${sid}|${itemId}|${itemId}`; // reading_list: occ = itemId (identity)

    // o MEMBRO marca "relendo" (highlight) — antes era owner-only (422)
    const set = await h.request(member.token, "POST", "/api/completion/flag", {
      source_key: key,
      flag: "highlight",
      value: "1",
    });
    expect(set.status).toBe(200);

    // dono E membro leem a flag (estado comum)
    for (const tok of [owner.token, member.token]) {
      const got = await h.request(tok, "GET", `/api/completion/flags?source_id=${sid}`);
      expect(got.status).toBe(200);
      expect((got.json.flags as any[]).some((f) => f.source_key === key && f.flag === "highlight")).toBe(true);
    }

    // §9: estranho não lê as flags (vazio) nem consegue setar (unknown_source)
    const strangerFlags = await h.request(stranger.token, "GET", `/api/completion/flags?source_id=${sid}`);
    expect((strangerFlags.json.flags as any[]).length).toBe(0);
    const strangerSet = await h.request(stranger.token, "POST", "/api/completion/flag", {
      source_key: key,
      flag: "highlight",
      value: "1",
    });
    expect(strangerSet.status).toBe(422);
  });

  it("o membro LIMPA uma flag que o dono pôs (é comum, não trava em quem pôs)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const sid = await newShared(owner, member, "reading_list", "Estante");
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Livro", kind: "book" });
    const key = `${sid}|${it.json.item.id}|${it.json.item.id}`;
    // dono põe, membro limpa
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(
      (
        await h.request(member.token, "POST", "/api/completion/flag", {
          source_key: key,
          flag: "highlight",
          value: null,
        })
      ).status,
    ).toBe(200);
    const got = await h.request(owner.token, "GET", `/api/completion/flags?source_id=${sid}`);
    expect((got.json.flags as any[]).length).toBe(0);
  });
});

// AGENDA (calendar) compartilhada — eventos moram em tabela própria (agenda_events); o escopo
// passou a resolver o DONO via sourceAccess. Prova: membro lê e cria eventos; estranho bloqueado.
describe("Agenda (calendar) compartilhada · escopo por dono via sourceAccess", () => {
  async function sharedCalendar() {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Par");
    const r = await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);
    return { owner, member, sid };
  }
  const RANGE = "from=2026-07-01&to=2026-07-31";

  it("membro LÊ o evento do dono e CRIA um que o dono vê; os dois na mesma agenda", async () => {
    const { owner, member, sid } = await sharedCalendar();
    // dono cria um evento
    const ev = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Consulta",
      date: "2026-07-10",
      start_time: "15:00",
      end_time: "16:00",
    });
    expect(ev.status).toBe(201);
    // membro lê
    const memberSees = await h.request(member.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect(memberSees.status).toBe(200);
    expect((memberSees.json.occurrences as any[]).some((o) => o.title === "Consulta")).toBe(true);
    // membro cria; o dono vê
    const ev2 = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Cinema",
      date: "2026-07-12",
      start_time: "20:00",
      end_time: "22:00",
    });
    expect(ev2.status).toBe(201);
    const ownerSees = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect((ownerSees.json.occurrences as any[]).some((o) => o.title === "Cinema")).toBe(true);
  });

  it("evento com fuso preserva o mesmo instante para participantes internacionais", async () => {
    const { owner, member, sid } = await sharedCalendar();
    await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "Europe/London" });
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "Australia/Melbourne" });

    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Friends call",
      date: "2026-08-14",
      start_time: "20:00",
      end_time: "20:20",
      time_zone: "Australia/Melbourne",
    });
    expect(created.status).toBe(201);

    const melbourne = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`,
    );
    const london = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    // Quem mora no fuso do evento lê a hora gravada e não recebe projeção nenhuma (nada se moveu);
    // quem está em Londres recebe — é a projeção que avisa a tela "esta leitura está deslocada".
    expect(melbourne.json.occurrences[0].viewer_start_time).toBeUndefined();
    expect(melbourne.json.occurrences[0].start_time).toBe("20:00");
    expect(london.json.occurrences[0]).toMatchObject({ viewer_date: "2026-08-14", viewer_start_time: "11:00" });
  });

  // A LENTE DE VIAGEM. `viewer_tz` projeta a leitura noutro fuso e NÃO grava nada: a conta segue
  // com o fuso de casa, que é quem decide as 8h do cron de lembrete. Ler de Lisboa não pode mudar
  // a hora em que o e-mail toca.
  it("viewer_tz projeta a agenda noutro fuso sem tocar no fuso da conta", async () => {
    const { member, sid } = await sharedCalendar();
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Reunião",
      date: "2026-08-14",
      start_time: "14:00",
      end_time: "15:00",
      time_zone: "America/Sao_Paulo",
    });
    expect(created.status).toBe(201);

    // Sem lente o fuso da conta é o do evento, então NADA se move — e a projeção não vem. Presença
    // de `viewer_*` significa "esta leitura está deslocada", e a tela usa exatamente isso pra decidir
    // se imprime o fuso do evento embaixo do título. Mandar a projeção quando ela é igual fazia todo
    // evento comum exibir "America/Sao_Paulo" sem motivo.
    const semLente = await h.request(member.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    expect(semLente.json.occurrences[0].viewer_start_time).toBeUndefined();
    expect(semLente.json.occurrences[0].start_time).toBe("14:00");

    const deLisboa = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14&viewer_tz=Europe%2FLisbon`,
    );
    // 14:00 em São Paulo (UTC-3) é 18:00 em Lisboa (UTC+1 no verão europeu)
    expect(deLisboa.json.occurrences[0]).toMatchObject({ viewer_date: "2026-08-14", viewer_start_time: "18:00" });
    // a hora GRAVADA não se move: recorrência, edição e source_key dependem dela (CONTRACTS §7)
    expect(deLisboa.json.occurrences[0].start_time).toBe("14:00");

    // e a conta continua em São Paulo — a lente é leitura, não escrita
    const eu = await h.request(member.token, "GET", "/api/auth/me");
    expect(eu.json.user.time_zone).toBe("America/Sao_Paulo");
  });

  it("viewer_tz inválido é ignorado em silêncio — lente torta não impede a agenda de abrir", async () => {
    const { member, sid } = await sharedCalendar();
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Reunião",
      date: "2026-08-14",
      start_time: "14:00",
      time_zone: "America/Sao_Paulo",
    });
    const torto = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14&viewer_tz=Nao%2FExiste`,
    );
    expect(torto.status).toBe(200);
    expect(torto.json.occurrences[0].start_time).toBe("14:00");
  });

  it("evento legado sem fuso continua como tempo de parede", async () => {
    const { owner, member, sid } = await sharedCalendar();
    await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "Europe/London" });
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "Australia/Melbourne" });
    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Legacy wall time",
      date: "2026-08-14",
      start_time: "20:00",
      time_zone: null,
    });
    await h.db.prepare("UPDATE agenda_events SET time_zone = NULL WHERE id = ?1").bind(created.json.event.id).run();
    const london = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    expect(london.json.occurrences[0]).toMatchObject({ start_time: "20:00", time_zone: null });
    expect(london.json.occurrences[0].viewer_start_time).toBeUndefined();
  });

  it("conta sem fuso não transforma evento novo em UTC quando declara o fuso depois", async () => {
    const { owner, sid } = await sharedCalendar();
    // Conta legada sem fuso: o aparelho não apaga o fuso de ninguém, então a fixture começa sem ele.
    await h.db.prepare("UPDATE users SET time_zone = NULL WHERE id = ?1").bind(owner.id).run();

    const created = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Horário flutuante",
      date: "2026-08-20",
      start_time: "14:00",
      end_time: "15:00",
    });
    expect(created.status).toBe(201);
    const stored = await h.db
      .prepare("SELECT time_zone FROM agenda_events WHERE id = ?1 AND user_id = ?2")
      .bind(created.json.event.id, owner.id)
      .first<{ time_zone: string | null }>();
    expect(stored?.time_zone).toBeNull();

    const declared = await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    expect(declared.status).toBe(200);
    const seen = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-20&to=2026-08-20`);
    expect(seen.status).toBe(200);
    expect(seen.json.occurrences[0]).toMatchObject({ start_time: "14:00", time_zone: null });
    expect(seen.json.occurrences[0].viewer_start_time).toBeUndefined();
  });

  it("§9 · estranho não lê nem cria evento na agenda compartilhada de outro", async () => {
    const { owner, sid } = await sharedCalendar();
    const stranger = await h.createUser("Estranho");
    await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Privado",
      date: "2026-07-10",
    });
    // ler → not_found (não vaza)
    const read = await h.request(stranger.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect(read.status).toBe(404);
    // criar → not_found
    const write = await h.request(stranger.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Invasor",
      date: "2026-07-11",
    });
    expect(write.status).toBe(404);
  });
});

// NOTE (Caderno-de-uma-página) compartilhado — o corpo mora em source_items (payload.body), então
// já passa por sourceAccess. (Não confundir com o /writing, que é note_pages e não é fonte.)
describe("Caderno (note) compartilhado · corpo em source_items via sourceAccess", () => {
  it("membro lê e edita o corpo da nota; estranho bloqueado (§9)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Par");
    const stranger = await h.createUser("Estranho");
    const r = await h.request(owner.token, "POST", "/api/sources", { type: "note", title: "Âncora" });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, {
      title: "nota",
      kind: "note",
      payload: { body: "primeira linha do dono" },
    });
    const itemId = it.json.item.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);

    // membro vê o corpo
    const shared = findSource(await getSources(member.token), sid);
    expect(shared.items.find((i: any) => i.id === itemId)?.payload.body).toBe("primeira linha do dono");
    // membro edita o corpo (via sourceAccess); o dono vê
    const edit = await h.request(member.token, "PATCH", `/api/sources/${sid}/items/${itemId}`, {
      payload: { body: "editado pelo par" },
    });
    expect(edit.status).toBe(200);
    const ownerSees = findSource(await getSources(owner.token), sid);
    expect(ownerSees.items.find((i: any) => i.id === itemId)?.payload.body).toBe("editado pelo par");
    // §9: estranho não vê
    expect(findSource(await getSources(stranger.token), sid)).toBeFalsy();
  });
});
