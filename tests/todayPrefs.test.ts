// tests/todayPrefs.test.ts: CONTRACT of the "shows on Today" toggle (0013 · user_source_prefs).
//
// The preference is PER PERSON: a member hiding a shared source from THEIR Today cannot touch the owner's Today
// (nor the reverse). And §9 as always: whoever has no access to the source gets not_found, the toggle neither
// confirms nor denies that the source exists. owner_name (who shared it) appears only to the MEMBER, and it is
// display_name, never the email.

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

describe("'on Today' toggle (user_source_prefs)", () => {
  it("the owner hides and shows their own source again; the flag appears only when hidden", async () => {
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

  it("the MEMBER's choice does not leak to the owner (and vice versa): per-person preference", async () => {
    const { owner, member, sid } = await sharedFixture();

    // member hides it from their Today
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(200);
    expect(find(await getSources(member.token), sid).hide_today).toBe(true);
    // the owner still sees the source on their Today (without the flag)
    expect(find(await getSources(owner.token), sid).hide_today).toBeUndefined();

    // dono esconde a dele; membro volta a mostrar a dele — independentes
    expect((await h.request(owner.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(200);
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/today`, { show: true })).status).toBe(200);
    expect(find(await getSources(owner.token), sid).hide_today).toBe(true);
    expect(find(await getSources(member.token), sid).hide_today).toBeUndefined();
  });

  it("§9 · a stranger gets not_found (does not confirm the source exists); invalid body is 422", async () => {
    const { sid } = await sharedFixture();
    const stranger = await h.createUser("Estranho");
    expect((await h.request(stranger.token, "POST", `/api/sources/${sid}/today`, { show: false })).status).toBe(404);

    const owner2 = await h.createUser("Outra");
    const sid2 = await newList(owner2);
    expect((await h.request(owner2.token, "POST", `/api/sources/${sid2}/today`, {})).status).toBe(422);
  });

  it("owner_name: the member sees WHO shared (display_name); the owner does not carry the field", async () => {
    const { owner, member, sid } = await sharedFixture();
    expect(find(await getSources(member.token), sid).owner_name).toBe("Dona");
    expect(find(await getSources(owner.token), sid).owner_name).toBeUndefined();
    // and never the email
    expect(JSON.stringify(find(await getSources(member.token), sid))).not.toContain("@");
  });
});
