// tests/accountAge.test.ts: the server says WHEN the account was born, and whoever decides "this person is new"
// asks that, never infers it from having content.
//
// The bug this locks down: "old account" was once guessed from "has sources?", and whoever accepts a shared source
// invitation before signing up (or adopts Scott's routine) reaches the FIRST visit with content ready, and was
// treated as a veteran in minute one. Without `created_at` in the payload the client cannot tell them apart, and
// every screen that wants to talk to newcomers gets it wrong again.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("CONTRACT · account age comes from the server", () => {
  it("signup and /me return created_at, and it is a real date", async () => {
    const antes = Date.now();
    const registrada = await h.request(null, "POST", "/api/auth/register", {
      email: "idade@example.com",
      password: "corrente-azul-9",
      display_name: "Idade",
      locale: "pt",
    });
    expect(registrada.status).toBe(201);

    const criadaEm = (await registeredUser(h, "idade@example.com")).created_at;
    expect(typeof criadaEm).toBe("string");

    // SQLite stores "2026-08-11 22:28:59" (no T or Z): it is UTC, but Date.parse would read it as LOCAL time and
    // the account would seem born in the future in a negative time zone. The client normalizes before comparing,
    // and here the assertion does the same to prove the date is truly usable.
    const iso = criadaEm.includes("T") ? criadaEm : `${criadaEm.replace(" ", "T")}Z`;
    const t = Date.parse(iso);
    expect(Number.isFinite(t)).toBe(true);
    // born now: not before the start of this test, nor after its end (1 min of slack)
    expect(t).toBeGreaterThanOrEqual(antes - 60_000);
    expect(t).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it("the session's /me carries the SAME created_at as signup (it does not change on each read)", async () => {
    const user = await h.createUser("Constante");
    const um = await h.request(user.token, "GET", "/api/auth/me");
    const dois = await h.request(user.token, "GET", "/api/auth/me");
    expect(um.status).toBe(200);
    expect(typeof um.json.user.created_at).toBe("string");
    expect(dois.json.user.created_at).toBe(um.json.user.created_at);
  });

  it("§9 · the age is that OF THE ACCOUNT that asked: one does not receive the other's date", async () => {
    const ana = await h.createUser("Ana");
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(ana.id).run();
    const bia = await h.createUser("Bia");

    const daAna = (await h.request(ana.token, "GET", "/api/auth/me")).json.user.created_at as string;
    const daBia = (await h.request(bia.token, "GET", "/api/auth/me")).json.user.created_at as string;

    expect(daAna).toBe("2020-01-01 00:00:00");
    expect(daBia).not.toBe(daAna);
  });
});
