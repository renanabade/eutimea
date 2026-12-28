// tests/todayPrefs.test.ts — CONTRATO do toggle "aparece no Hoje" (0013 · user_source_prefs).
//
// A preferência é POR PESSOA: o membro esconder uma fonte compartilhada do Hoje DELE não pode
// mexer no Hoje do dono (nem o contrário). E §9 de sempre: quem não tem acesso à fonte recebe
// not_found — o toggle não confirma nem nega que a fonte exista. owner_name (quem compartilhou)
// só aparece pro MEMBRO, e é display_name — nunca e-mail.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function newList(owner: TestUser, title = "Compras") {
  const r = await h.request(owner.token, "POST", "/api/sources", { type: "list", title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
async function getSources(token: string) {
  const r = await h.request(token, "GET", "/api/sources");
  expect(r.status).toBe(200);
  return r.json.sources as any[];
}
const find = (sources: any[], sid: string) => sources.find((s) => s.id === sid);

async function sharedFixture() {
  const owner = await h.createUser("Dona");
  const member = await h.createUser("Convidado");
  const sid = await newList(owner);
  const inv = await h.request(owner.token, "POST", `/api/sources/${sid}/invite`);
  expect(inv.status).toBe(201);
  const joined = await h.request(member.token, "POST", `/api/invites/${inv.json.token}/accept`);
  expect(joined.status).toBe(201);
  return { owner, member, sid };
}

describe("toggle 'no Hoje' (user_source_prefs)", () => {
  it("dono esconde e volta a mostrar a própria fonte; a flag aparece só quando escondida", async () => {
    const owner = await h.createUser("Solo");
    const sid = await newList(owner, "Recados");

    expect(find(await getSources(owner.token), sid).hide_today).toBeUndefined();

    const off = await h.request(owner.token, "POST", `/api/sources/${sid}/today`, { show: false });
    expect(off.status).toBe(200);
    expect(off.json.hide_today).toBe(true);
    expect(find(await getSources(owner.token), sid).hide_today).toBe(true);

    const on = await h.request(owner.token, "POST", `/api/sources/${sid}/today`, { show: true });
    expect(on.status).toBe(200);
    expect(find(await getSources(owner.token), sid).hide_today).toBeUndefined();
  });

  it("a escolha do MEMBRO não vaza pro dono (e vice-versa) — preferência por pessoa", async () => {
    const { owner, member, sid } = await sharedFixture();

    // membro esconde do Hoje dele
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(200);
    expect(find(await getSources(member.token), sid).hide_today).toBe(true);
    // o dono segue vendo a fonte no Hoje dele (sem a flag)
    expect(find(await getSources(owner.token), sid).hide_today).toBeUndefined();

    // dono esconde a dele; membro volta a mostrar a dele — independentes
    expect((await h.request(owner.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(200);
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/today`, { show: true })).status).toBe(200);
    expect(find(await getSources(owner.token), sid).hide_today).toBe(true);
    expect(find(await getSources(member.token), sid).hide_today).toBeUndefined();
  });

  it("§9 · estranho recebe not_found (não confirma que a fonte existe); body inválido é 422", async () => {
    const { sid } = await sharedFixture();
    const stranger = await h.createUser("Estranho");
    expect((await h.request(stranger.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(404);

    const owner2 = await h.createUser("Outra");
    const sid2 = await newList(owner2);
    expect((await h.request(owner2.token, "POST", `/api/sources/${sid2}/today`, {})).status).toBe(422);
  });

  it("owner_name: o membro vê QUEM compartilhou (display_name); o dono não carrega o campo", async () => {
    const { owner, member, sid } = await sharedFixture();
    expect(find(await getSources(member.token), sid).owner_name).toBe("Dona");
    expect(find(await getSources(owner.token), sid).owner_name).toBeUndefined();
    // e nunca o e-mail
    expect(JSON.stringify(find(await getSources(member.token), sid))).not.toContain("@");
  });
});
