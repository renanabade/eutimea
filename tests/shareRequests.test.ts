// tests/shareRequests.test.ts — CONTRATO de compartilhar com um amigo (CONTRACTS §13): amizade não dá
// acesso, só o aceite dá; pedido cancelado, recusado, vencido ou de ex-amigo não vale; e ninguém mexe
// no pedido de outra conta.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function befriend(a: TestUser, b: TestUser): Promise<string> {
  const token = (await h.request(a.token, "POST", "/api/friends/invite")).json.token as string;
  expect((await h.request(b.token, "POST", "/api/friends/accept", { token })).status).toBe(200);
  const friends = (await h.request(a.token, "GET", "/api/friends/list")).json.friends as { id: string }[];
  return friends[friends.length - 1]!.id;
}
async function newSource(owner: TestUser, title = "Lista sintética", type = "list"): Promise<string> {
  const r = await h.request(owner.token, "POST", "/api/sources", { type, title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
const ask = (user: TestUser, sid: string, friendId: string) =>
  h.request(user.token, "POST", `/api/sources/${sid}/friend-requests`, { friend_id: friendId });
const incoming = async (user: TestUser) =>
  (await h.request(user.token, "GET", "/api/share-requests")).json.requests as any[];
const answer = (user: TestUser, id: string, what: "accept" | "decline") =>
  h.request(user.token, "POST", `/api/share-requests/${id}/${what}`, {});
const canRead = async (user: TestUser, sid: string) =>
  (await h.request(user.token, "GET", `/api/sources/${sid}/members`)).status === 200;
const statuses = async (owner: TestUser, sid: string) =>
  ((await h.request(owner.token, "GET", `/api/sources/${sid}/friend-requests`)).json.friends as any[]).map(
    (f) => f.status,
  );

/** Dona e amigo, uma fonte e o pedido aberto. */
async function pending() {
  const owner = await h.createUser("Dona sintética");
  const friend = await h.createUser("Amigo sintético");
  const friendId = await befriend(owner, friend);
  const sid = await newSource(owner);
  expect((await ask(owner, sid, friendId)).status).toBe(201);
  const [request] = await incoming(friend);
  return { owner, friend, friendId, sid, id: request.id as string, request };
}

describe("compartilhar com um amigo", () => {
  it("o pedido mostra só o nome e não dá acesso; o aceite dá", async () => {
    const { owner, friend, sid, id, request } = await pending();
    expect(Object.keys(request).sort()).toEqual(["from_avatar", "from_name", "id", "title", "type"]);
    expect(request).toMatchObject({ title: "Lista sintética", from_name: "Dona sintética", type: "list" });
    expect(await canRead(friend, sid)).toBe(false);
    expect(await statuses(owner, sid)).toEqual(["pending"]);

    const accepted = await answer(friend, id, "accept");
    expect(accepted.status).toBe(200);
    expect(accepted.json.source_id).toBe(sid);
    expect(await canRead(friend, sid)).toBe(true);
    expect(await incoming(friend)).toEqual([]);
    expect(await statuses(owner, sid)).toEqual(["member"]);
  });

  it("a lista de amigos do painel não expõe id de conta e é só do dono", async () => {
    const { owner, friend, sid, id } = await pending();
    const r = await h.request(owner.token, "GET", `/api/sources/${sid}/friend-requests`);
    expect(Object.keys(r.json.friends[0]).sort()).toEqual(["avatar", "id", "name", "status"]);
    expect(JSON.stringify(r.json)).not.toContain(friend.id);
    expect((await h.request(friend.token, "GET", `/api/sources/${sid}/friend-requests`)).status).toBe(404);
    // Participante também não convida nem vê os amigos do dono.
    await answer(friend, id, "accept");
    expect((await h.request(friend.token, "GET", `/api/sources/${sid}/friend-requests`)).status).toBe(404);
    const other = await h.createUser("Outra sintética");
    expect((await ask(friend, sid, await befriend(friend, other))).status).toBe(404);
  });

  it("só convida amigo próprio, pelo id da amizade", async () => {
    const { owner, sid } = await pending();
    const stranger = await h.createUser("Estranho sintético");
    const third = await h.createUser("Terceira sintética");
    const foreign = await befriend(stranger, third);
    expect((await ask(owner, sid, stranger.id)).status).toBe(404);
    expect((await ask(owner, sid, foreign)).status).toBe(404);
    expect((await ask(stranger, sid, foreign)).status).toBe(404); // fonte alheia
    expect(await incoming(stranger)).toEqual([]);
    expect(await incoming(third)).toEqual([]);
  });

  it("terceiro não vê, não aceita e não recusa o pedido de outra conta", async () => {
    const { owner, friend, sid, id } = await pending();
    const third = await h.createUser("Terceira sintética");
    await befriend(owner, third); // amiga da dona, mas não convidada
    expect(await incoming(third)).toEqual([]);
    expect((await answer(third, id, "accept")).status).toBe(404);
    expect((await answer(third, id, "decline")).status).toBe(404);
    expect((await answer(owner, id, "accept")).status).toBe(404);
    expect(await canRead(third, sid)).toBe(false);
    expect(await incoming(friend)).toHaveLength(1);
    expect((await h.request(null, "GET", "/api/share-requests")).status).toBe(401);
  });

  it("recusado, cancelado ou vencido não vale mais", async () => {
    const declined = await pending();
    expect((await answer(declined.friend, declined.id, "decline")).status).toBe(200);
    expect((await answer(declined.friend, declined.id, "accept")).status).toBe(404);
    expect(await statuses(declined.owner, declined.sid)).toEqual(["none"]);

    const canceled = await pending();
    const del = await h.request(
      canceled.owner.token,
      "DELETE",
      `/api/sources/${canceled.sid}/friend-requests/${canceled.friendId}`,
    );
    expect(del.status).toBe(200);
    expect((await answer(canceled.friend, canceled.id, "accept")).status).toBe(404);

    const expired = await pending();
    await h.db
      .prepare("UPDATE share_requests SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1")
      .bind(expired.id)
      .run();
    expect(await incoming(expired.friend)).toEqual([]);
    expect((await answer(expired.friend, expired.id, "accept")).status).toBe(404);
    // Convidar de novo reabre o mesmo pedido.
    expect((await ask(expired.owner, expired.sid, expired.friendId)).status).toBe(201);
    expect(await incoming(expired.friend)).toHaveLength(1);
    for (const flow of [declined, canceled, expired]) expect(await canRead(flow.friend, flow.sid)).toBe(false);
  });

  it("desfazer a amizade cancela o que está aberto e mantém o que foi aceito", async () => {
    const { owner, friend, friendId, sid, id } = await pending();
    await answer(friend, id, "accept");
    const second = await newSource(owner, "Outra lista");
    await ask(owner, second, friendId);
    const [open] = await incoming(friend);
    // Uma amizade alheia não apaga nada daqui.
    const third = await h.createUser("Terceira sintética");
    expect((await h.request(third.token, "DELETE", `/api/friends/${friendId}`)).status).toBe(404);
    expect(await incoming(friend)).toHaveLength(1);

    expect((await h.request(friend.token, "DELETE", `/api/friends/${friendId}`)).status).toBe(200);
    expect(await incoming(friend)).toEqual([]);
    expect((await answer(friend, open.id, "accept")).status).toBe(404);
    expect(await canRead(friend, second)).toBe(false);
    expect(await canRead(friend, sid)).toBe(true);
    // Refazer a amizade não ressuscita o convite antigo.
    await befriend(owner, friend);
    expect(await incoming(friend)).toEqual([]);
  });

  it("quem foi removido da fonte não volta por um pedido esquecido", async () => {
    const { owner, friend, sid, id } = await pending();
    const link = await h.request(owner.token, "POST", `/api/sources/${sid}/invite`);
    expect((await h.request(friend.token, "POST", `/api/invites/${link.json.token}/accept`)).status).toBe(201);
    expect(await incoming(friend)).toEqual([]); // já participa
    expect((await h.request(owner.token, "DELETE", `/api/sources/${sid}/members/${friend.id}`)).status).toBe(200);
    expect(await incoming(friend)).toEqual([]);
    expect((await answer(friend, id, "accept")).status).toBe(404);
    expect(await canRead(friend, sid)).toBe(false);
  });

  it("o limite de participantes vale no aceite e o pedido continua aberto", async () => {
    const { owner, friend, sid, id } = await pending();
    for (let i = 0; i < 10; i++) {
      const user = await h.createUser(`Participante ${i}`);
      await h.db.prepare("INSERT INTO source_members (source_id, user_id) VALUES (?1, ?2)").bind(sid, user.id).run();
    }
    const full = await answer(friend, id, "accept");
    expect(full.status).toBe(422);
    expect(full.json).toMatchObject({ error: "limit_reached", limit: "members" });
    expect(await canRead(friend, sid)).toBe(false);
    expect(await incoming(friend)).toHaveLength(1);
    const other = await h.createUser("Outra sintética");
    expect((await ask(owner, sid, await befriend(owner, other))).status).toBe(422);
  });

  it("Ritmo não se compartilha", async () => {
    const { owner, friendId } = await pending();
    const rhythm = await newSource(owner, "Ritmo semanal", "rhythm");
    expect((await ask(owner, rhythm, friendId)).status).toBe(422);
  });
});
