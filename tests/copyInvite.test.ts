import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function source(owner: TestUser, type = "list", title = "Plano da casa") {
  const response = await h.request(owner.token, "POST", "/api/sources", { type, title });
  expect(response.status).toBe(201);
  return response.json.source as { id: string };
}

describe("sending an independent copy", () => {
  it("creates a single-use link and delivers its own source, without collaboration", async () => {
    const sender = await h.createUser("Remetente");
    const recipient = await h.createUser("Destino");
    const other = await h.createUser("Outra pessoa");
    const original = await source(sender);
    await h.request(sender.token, "POST", `/api/sources/${original.id}/items`, {
      title: "Comprar pão",
      payload: { note: "integral" },
    });

    const created = await h.request(sender.token, "POST", `/api/sources/${original.id}/copy-invite`, {});
    expect(created.status).toBe(201);
    const token = created.json.token as string;

    const publicPreview = await h.request(null, "GET", `/api/invite-preview/${token}`);
    expect(publicPreview.status).toBe(200);
    expect(publicPreview.json.invite).toMatchObject({
      title: "Plano da casa",
      owner_name: "Remetente",
      mode: "copy",
    });

    const accepted = await h.request(recipient.token, "POST", `/api/invites/${token}/accept`, {});
    expect(accepted.status).toBe(201);
    expect(accepted.json.copied).toBe(true);
    const copyId = accepted.json.source_id as string;
    expect(copyId).not.toBe(original.id);

    const copy = await h.db
      .prepare("SELECT user_id FROM sources WHERE id = ?1")
      .bind(copyId)
      .first<{ user_id: string }>();
    expect(copy?.user_id).toBe(recipient.id);
    const item = await h.db
      .prepare("SELECT source_id FROM source_items WHERE source_id = ?1")
      .bind(copyId)
      .first<{ source_id: string }>();
    expect(item?.source_id).toBe(copyId);
    expect(await h.db.prepare("SELECT 1 FROM source_members WHERE source_id = ?1").bind(copyId).first()).toBeNull();

    const repeated = await h.request(recipient.token, "POST", `/api/invites/${token}/accept`, {});
    expect(repeated.status).toBe(200);
    expect(repeated.json).toMatchObject({ source_id: copyId, copied: false });
    expect((await h.request(other.token, "POST", `/api/invites/${token}/accept`, {})).status).toBe(404);
    expect((await h.request(null, "GET", `/api/invite-preview/${token}`)).status).toBe(404);
  });

  it("keeps the link available when the destination account has a singleton conflict", async () => {
    const sender = await h.createUser("Tarefas remetente");
    const recipient = await h.createUser("Tarefas destino");
    const original = await source(sender, "tasks", "Tarefas enviadas");
    await source(recipient, "tasks", "Minhas tarefas");
    const created = await h.request(sender.token, "POST", `/api/sources/${original.id}/copy-invite`, {});
    const token = created.json.token as string;

    const rejected = await h.request(recipient.token, "POST", `/api/invites/${token}/accept`, {});
    expect(rejected.status).toBe(409);
    expect(rejected.json.error).toBe("singleton_exists");
    const acceptance = await h.db.prepare("SELECT 1 FROM copy_invite_acceptances WHERE token = ?1").bind(token).first();
    expect(acceptance).toBeNull();
    expect((await h.request(null, "GET", `/api/invite-preview/${token}`)).status).toBe(200);
  });

  it("allows revoking the link before acceptance", async () => {
    const sender = await h.createUser("Revoga");
    const recipient = await h.createUser("Não recebe");
    const original = await source(sender, "list", "Lista breve");
    const created = await h.request(sender.token, "POST", `/api/sources/${original.id}/copy-invite`, {});
    const token = created.json.token as string;
    expect((await h.request(sender.token, "DELETE", `/api/sources/${original.id}/copy-invite`)).status).toBe(200);
    expect((await h.request(recipient.token, "POST", `/api/invites/${token}/accept`, {})).status).toBe(404);
  });
});
