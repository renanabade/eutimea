import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { prepareOwnershipTransfer } from "../worker/sources/transfer";
import { decryptSectionLabels, type SectionLabelsRow } from "../worker/lib/sourceCrypto";
import { encryptField, getOrCreateDek } from "../worker/lib/contentCrypto";
import type { Env } from "../worker/env";

const KEK = randomBytes(32).toString("base64");
const fakeEnv = { CONTENT_KEK: KEK } as unknown as Env;

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h.dispose();
});

async function createSource(owner: TestUser, type = "list", title = "Casa") {
  const response = await h.request(owner.token, "POST", "/api/sources", { type, title });
  expect(response.status).toBe(201);
  return response.json.source as { id: string };
}

async function addMember(owner: TestUser, member: TestUser, sourceId: string) {
  const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
  expect(invite.status).toBe(201);
  const accepted = await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {});
  expect(accepted.status).toBe(201);
  return invite.json.token as string;
}

describe("explicit ownership transfer", () => {
  it("requires acceptance, re-encrypts the content and keeps the previous owner as a participant", async () => {
    const owner = await h.createUser("Dona atual");
    const nextOwner = await h.createUser("Nova dona");
    const category = await h.request(owner.token, "POST", "/api/categories", { name: "Casa" });
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Lista de cuidado",
      category_ids: [category.json.category.id],
    });
    const sourceId = created.json.source.id as string;
    await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Remédio",
      payload: { note: "depois do almoço" },
    });
    const oldInvite = await addMember(owner, nextOwner, sourceId);

    const requested = await h.request(owner.token, "POST", `/api/sources/${sourceId}/transfer`, {
      to_user_id: nextOwner.id,
    });
    expect(requested.status).toBe(201);
    const pending = await h.request(nextOwner.token, "GET", `/api/sources/${sourceId}/transfer`);
    expect(pending.json.transfer).toMatchObject({
      from_user_id: owner.id,
      to_user_id: nextOwner.id,
      from_name: "Dona atual",
      me_target: true,
    });

    const accepted = await h.request(nextOwner.token, "POST", `/api/sources/${sourceId}/transfer/accept`, {});
    expect(accepted.status).toBe(200);
    expect(accepted.json.transferred).toBe(true);

    const source = await h.db
      .prepare("SELECT user_id, title, title_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ user_id: string; title: string; title_enc: string | null }>();
    expect(source?.user_id).toBe(nextOwner.id);
    expect(source?.title).toBe("");
    expect(source?.title_enc).toBeTruthy();
    const item = await h.db
      .prepare("SELECT user_id, title, title_enc FROM source_items WHERE source_id = ?1")
      .bind(sourceId)
      .first<{ user_id: string; title: string; title_enc: string | null }>();
    expect(item?.user_id).toBe(nextOwner.id);
    expect(item?.title).toBe("");
    expect(item?.title_enc).toBeTruthy();
    expect(
      await h.db.prepare("SELECT 1 FROM source_categories WHERE source_id = ?1").bind(sourceId).first(),
    ).toBeNull();

    const nextSources = await h.request(nextOwner.token, "GET", "/api/sources");
    const received = nextSources.json.sources.find((entry: any) => entry.id === sourceId);
    expect(received.title).toBe("Lista de cuidado");
    expect(received.items[0]).toMatchObject({ title: "Remédio", payload: { note: "depois do almoço" } });
    expect(received.shared_role).toBe("owner");
    const oldSources = await h.request(owner.token, "GET", "/api/sources");
    expect(oldSources.json.sources.find((entry: any) => entry.id === sourceId)?.shared_role).toBe("member");

    expect((await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, { title: "Água" })).status).toBe(
      201,
    );
    expect((await h.request(owner.token, "POST", `/api/invites/${oldInvite}/accept`, {})).status).toBe(404);
    const history = await h.db
      .prepare("SELECT from_user_id, to_user_id FROM source_ownership_history WHERE source_id = ?1")
      .bind(sourceId)
      .first<{ from_user_id: string; to_user_id: string }>();
    expect(history).toMatchObject({ from_user_id: owner.id, to_user_id: nextOwner.id });
  });

  // SENTINEL (2026-08-26): the Calendar goes through the transfer WHOLE, location included.
  //
  // The exceptions SELECT listed columns by hand and fell behind when migration 0038 added `location_enc`. TS did
  // not complain (ExceptionRow declares the column; D1 does not validate SQL against the type), at runtime it came
  // as `undefined`, the location decryption was never attempted, and the UPDATE wrote `location_enc = NULL` on the
  // SAME row: good ciphertext destroyed, no way back.
  //
  // The chosen case is an exception with LOCATION ONLY, and it is not a whim: it is the worst. Without a title,
  // `title` and `location` both stayed null and the `enc` flag went back to 0. The row lost the location AND the
  // mark that it was once encrypted. With a title along, `enc` survives and the loss goes more quietly.
  //
  // `CONTRACTS.md` §13: "Title, items and Calendar are re-encrypted for the new account."
  it("a calendar exception with a LOCATION survives the transfer: re-encrypted, never zeroed", async () => {
    const owner = await h.createUser("Dona da agenda");
    const nextOwner = await h.createUser("Nova dona da agenda");
    const calendar = await createSource(owner, "calendar", "Compromissos");

    const created = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: calendar.id,
      title: "Fisioterapia",
      date: "2026-09-01",
      recurrence: { freq: "weekly" },
    });
    expect(created.status).toBe(201);
    const seriesId = created.json.event.series_id as string;

    // "only this day was somewhere else": changes the LOCATION and nothing more.
    const ex = await h.request(owner.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-09-08",
      action: "modify",
      payload: { location: "Clínica da Avenida, sala 4" },
    });
    expect(ex.status).toBe(200);

    const readEx = () =>
      h.db
        .prepare(
          "SELECT id, title_enc, location_enc, enc FROM agenda_exceptions WHERE series_id = ?1 AND original_date = ?2",
        )
        .bind(seriesId, "2026-09-08")
        .first<{ id: string; title_enc: string | null; location_enc: string | null; enc: number }>();

    const antes = await readEx();
    expect(antes!.location_enc, "o local nasceu cifrado").toBeTruthy();
    expect(antes!.title_enc, "esta exceção não mexe no título").toBeNull();
    expect(antes!.enc).toBe(1);

    await addMember(owner, nextOwner, calendar.id);
    expect(
      (await h.request(owner.token, "POST", `/api/sources/${calendar.id}/transfer`, { to_user_id: nextOwner.id }))
        .status,
    ).toBe(201);
    expect((await h.request(nextOwner.token, "POST", `/api/sources/${calendar.id}/transfer/accept`, {})).status).toBe(
      200,
    );

    const depois = await readEx();
    expect(depois!.location_enc, "o local não pode virar NULL na transferência").toBeTruthy();
    expect(depois!.enc, "a linha não pode perder a marca de cifrada").toBe(1);

    // and what really matters: the new owner READS the location, decrypted with their DEK.
    const agenda = await h.request(nextOwner.token, "GET", `/api/agenda?scope=calendars&from=2026-09-08&to=2026-09-08`);
    expect(agenda.status).toBe(200);
    const dia = (agenda.json.occurrences as any[]).find((o) => o.date === "2026-09-08");
    expect(dia?.location).toBe("Clínica da Avenida, sala 4");
  });

  // SENTINEL (2026-08-26): read-to-write cannot use the fallback of read-to-show.
  //
  // decorateSectionsForClient swallows a decryption failure and returns the id in place of the label. That is a
  // declared pact (sourceCrypto.ts:235-238) and it is RIGHT for the screen: better a raw id than a broken page. But
  // the transfer reads with those same decorators and RE-ENCRYPTS the result over the SAME row. There the fallback
  // writes {sec_x: "sec_x"} over the good ciphertext and kills the label forever. A one-field corruption,
  // detectable today, would become permanent and silent.
  //
  // The case is set up with a swapped AAD: a perfectly valid ciphertext, encrypted with the right key but bound to
  // ANOTHER row id. GCM refuses it. It is the closest form of bit rot / partial restore that can be produced on
  // purpose.
  //
  // It corrupts ONLY sections_label_enc, on purpose: decryptTitle runs on the same path and has no try. Corrupting
  // the whole row would make the `rejects` pass while proving the TITLE, not the sidecar, the same trap that
  // already brought down one sentinel in this round.
  it("a sidecar that does not open STOPS the transfer, instead of re-encrypting the id over it", async () => {
    const owner = await h.createUser("Dona das seções");
    const nextOwner = await h.createUser("Nova dona das seções");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Quadro",
      config: { sections: [{ id: "sec-casa", label: "Casa" }] },
    });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;

    const row = () =>
      h.db
        .prepare("SELECT * FROM sources WHERE id = ?1")
        .bind(sourceId)
        .first<SectionLabelsRow & { sections_label_enc: string | null }>();

    const antes = await row();
    expect(antes!.sections_label_enc, "o rótulo nasceu no sidecar cifrado").toBeTruthy();

    // corrupts: same format, same key, AAD of another row → GCM refuses
    const dek = await getOrCreateDek(h.db, fakeEnv, owner.id);
    expect(dek, "a conta precisa ter DEK para o cenário existir").toBeTruthy();
    const amarradoNoutraLinha = await encryptField(
      JSON.stringify({ "sec-casa": "Casa" }),
      dek!,
      "sources",
      "outra-linha-qualquer",
      "sections",
    );
    await h.db
      .prepare("UPDATE sources SET sections_label_enc = ?1 WHERE id = ?2")
      .bind(amarradoNoutraLinha, sourceId)
      .run();

    // STEP 1, isolates the cause: the screen decryptor returns {} and does NOT throw. Without this, step 2 could be
    // passing for lack of a key, which is another defect with another fix.
    const comCorrupcao = await row();
    await expect(
      decryptSectionLabels(h.db, fakeEnv, "sources", comCorrupcao!),
      "o pacto de tela continua valendo: degrada, não derruba",
    ).resolves.toEqual({});

    // STEP 2, the sentinel: the path that RE-ENCRYPTS refuses instead of writing the id as the label. Try/catch
    // instead of `.rejects`: on the success path the function returns D1 statements, which are RPC proxies; vitest
    // tries to format them for the failure message and dies with "The RPC receiver does not implement the method
    // inspect", hiding what really went wrong.
    let recusou = false;
    try {
      await prepareOwnershipTransfer(h.db, fakeEnv, sourceId, owner.id, nextOwner.id, null);
    } catch {
      recusou = true;
    }
    expect(recusou, "recifrar por cima de um sidecar ilegível é perda permanente").toBe(true);

    const depois = await row();
    expect(depois!.sections_label_enc, "nada pode ter sido gravado por cima").toBe(amarradoNoutraLinha);
  });

  it("only allows choosing someone who already participates", async () => {
    const owner = await h.createUser("Sem atalho");
    const stranger = await h.createUser("Estranha");
    const created = await createSource(owner);
    const response = await h.request(owner.token, "POST", `/api/sources/${created.id}/transfer`, {
      to_user_id: stranger.id,
    });
    expect(response.status).toBe(422);
    expect(response.json.error).toBe("member_required");
  });

  it("does not hand over a singleton when the destination routine already has the same role", async () => {
    const owner = await h.createUser("Tarefas origem");
    const nextOwner = await h.createUser("Tarefas destino");
    const original = await createSource(owner, "tasks", "Tarefas da família");
    await createSource(nextOwner, "tasks", "Minhas tarefas");
    await addMember(owner, nextOwner, original.id);
    await h.request(owner.token, "POST", `/api/sources/${original.id}/transfer`, { to_user_id: nextOwner.id });

    const accepted = await h.request(nextOwner.token, "POST", `/api/sources/${original.id}/transfer/accept`, {});
    expect(accepted.status).toBe(409);
    expect(accepted.json.error).toBe("singleton_exists");
    const source = await h.db
      .prepare("SELECT user_id FROM sources WHERE id = ?1")
      .bind(original.id)
      .first<{ user_id: string }>();
    expect(source?.user_id).toBe(owner.id);
  });
});
