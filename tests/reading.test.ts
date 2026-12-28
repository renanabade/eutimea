// tests/reading.test.ts — CONTRATO das leituras (reading_list, CONTRACTS §6): duas flags
// ortogonais — lido (completion_log) e destaque/relendo (item_flags 'highlight') — combinadas
// só na renderização. FL1: marcar "lido" tem que LIMPAR o destaque no SERVIDOR
// (worker/routes/completion.ts /completion/toggle), pra valer venha do Today, da estante ou da
// lista simples — todo mundo cai no MESMO endpoint. Sem isso o livro ficava riscado E aparecendo
// em "Continuar" ao mesmo tempo, e desmarcar reaparecia como "· relendo" sem escolha da pessoa.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function newSource(owner: TestUser, type: string, title = "Estante") {
  const r = await h.request(owner.token, "POST", "/api/sources", { type, title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
async function newBook(owner: TestUser, sid: string, title = "Duna") {
  const r = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title, kind: "book" });
  expect(r.status).toBe(201);
  return r.json.item.id as string;
}
// reading_list: granularidade 'identity' → occurrenceKey = itemId (shared/keys.ts).
const bookKey = (sid: string, itemId: string) => `${sid}|${itemId}|${itemId}`;

async function isDone(token: string, key: string) {
  const r = await h.request(token, "GET", "/api/completion");
  expect(r.status).toBe(200);
  return (r.json.done_keys as string[]).includes(key);
}
async function hasHighlight(token: string, sid: string, key: string) {
  const r = await h.request(token, "GET", `/api/completion/flags?source_id=${sid}`);
  expect(r.status).toBe(200);
  return (r.json.flags as { source_key: string; flag: string }[]).some(
    (f) => f.source_key === key && f.flag === "highlight",
  );
}

describe("FL1 · marcar 'lido' limpa o destaque (reading_list)", () => {
  it("livro destacado (lendo agora) → marcar lido apaga o destaque na MESMA chamada", async () => {
    const owner = await h.createUser("Leitora");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid);
    const key = bookKey(sid, itemId);

    // destaca (ex.: estrela da estante = "lendo agora")
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(await hasHighlight(owner.token, sid, key)).toBe(true);

    // marca "lido" — o MESMO /toggle que Today, estante e lista simples chamam
    const toggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(toggled.status).toBe(200);

    // riscado E sem destaque ao mesmo tempo (antes: ficava riscado E em "Continuar")
    expect(await isDone(owner.token, key)).toBe(true);
    expect(await hasHighlight(owner.token, sid, key)).toBe(false);
  });

  it("desmarcar depois de lido NÃO reaparece como 'relendo' sem escolha da pessoa", async () => {
    const owner = await h.createUser("Leitor");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Neuromancer");
    const key = bookKey(sid, itemId);

    await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" });
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true }); // limpa o destaque

    // desmarca "lido" (ex.: undo/engano) — done=false não mexe em flags
    const untoggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false });
    expect(untoggled.status).toBe(200);

    expect(await isDone(owner.token, key)).toBe(false);
    expect(await hasHighlight(owner.token, sid, key)).toBe(false); // não virou "relendo" sozinho
  });

  it("livro nunca destacado → marcar lido não erra (DELETE de flag inexistente é inerte)", async () => {
    const owner = await h.createUser("Leitora2");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Livro simples");
    const key = bookKey(sid, itemId);

    const toggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(toggled.status).toBe(200);
    expect(await isDone(owner.token, key)).toBe(true);
  });

  it("fluxo EXPLÍCITO de relendo continua funcionando (desmarcar + destacar de novo)", async () => {
    const owner = await h.createUser("Releitora");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Fundação");
    const key = bookKey(sid, itemId);

    // termina o livro (sem destaque)
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(await isDone(owner.token, key)).toBe(true);

    // "marcar de novo sobre o riscado" (CONTRACTS §6) — a UI faz os DOIS passos: desmarca lido,
    // e SÓ ENTÃO destaca de novo. done=false não mexe em flags, então o destaque pega.
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(200);
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);

    expect(await isDone(owner.token, key)).toBe(false);
    expect(await hasHighlight(owner.token, sid, key)).toBe(true); // relendo, agora por ESCOLHA
  });

  it("a regra é do TIPO reading_list, não de qualquer flag chamada 'highlight' noutra fonte", async () => {
    const owner = await h.createUser("Comprador");
    const sid = await newSource(owner, "list", "Compras");
    const r = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Arroz" });
    const itemId = r.json.item.id as string;
    // list: granularidade 'date' → occurrenceKey é a data (não o itemId)
    const key = `${sid}|2026-07-18|${itemId}`;

    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);

    // fonte NÃO é reading_list → done=true não mexe na flag
    expect(await hasHighlight(owner.token, sid, key)).toBe(true);
  });

  it("fonte reading_list COMPARTILHADA: o membro marca lido e o destaque some pros DOIS", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const sid = await newSource(owner, "reading_list", "Estante do casal");
    const itemId = await newBook(owner, sid, "Livro do casal");
    const key = bookKey(sid, itemId);

    const inv = await h.request(owner.token, "POST", `/api/sources/${sid}/invite`);
    expect(inv.status).toBe(201);
    expect((await h.request(member.token, "POST", `/api/invites/${inv.json.token}/accept`)).status).toBe(201);

    // o DONO destaca; o MEMBRO marca como lido (estado comum — sourceAccess)
    await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" });
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);

    for (const tok of [owner.token, member.token]) {
      expect(await isDone(tok, key)).toBe(true);
      expect(await hasHighlight(tok, sid, key)).toBe(false);
    }
  });
});
