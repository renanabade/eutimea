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

describe("transferência explícita de propriedade", () => {
  it("exige aceite, recifra o conteúdo e mantém o dono anterior como participante", async () => {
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

  // SENTINELA (2026-08-26) — a Agenda atravessa a transferência INTEIRA, inclusive o local.
  //
  // O SELECT das exceções listava colunas à mão e ficou para trás quando a migration 0038
  // acrescentou `location_enc`. O TS não reclamava (ExceptionRow declara a coluna; D1 não valida
  // SQL contra o tipo), em runtime vinha `undefined`, a decifra do local nunca era tentada, e o
  // UPDATE gravava `location_enc = NULL` na MESMA linha: ciphertext bom destruído, sem volta.
  //
  // O caso escolhido é exceção SÓ COM LOCAL, e não é capricho — é o pior: sem título, `title` e
  // `location` ficavam os dois nulos e o flag `enc` voltava a 0. A linha perdia o local E a marca
  // de que um dia foi cifrada. Com título junto, o `enc` sobrevive e a perda passa mais quieta.
  //
  // `CONTRACTS.md` §13: "Título, itens e Agenda são recifrados para a nova conta."
  it("exceção de agenda com LOCAL atravessa a transferência — recifrada, nunca zerada", async () => {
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

    // "só este dia foi noutro lugar": muda o LOCAL e nada mais.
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

    // e o que importa de verdade: a nova dona LÊ o local, decifrado com a DEK dela.
    const agenda = await h.request(nextOwner.token, "GET", `/api/agenda?scope=calendars&from=2026-09-08&to=2026-09-08`);
    expect(agenda.status).toBe(200);
    const dia = (agenda.json.occurrences as any[]).find((o) => o.date === "2026-09-08");
    expect(dia?.location).toBe("Clínica da Avenida, sala 4");
  });

  // SENTINELA (2026-08-26) — ler-para-gravar não pode usar o fallback de ler-para-mostrar.
  //
  // decorateSectionsForClient engole falha de decifra e devolve o id no lugar do rótulo. Isso é
  // pacto declarado (sourceCrypto.ts:235-238) e é CERTO para tela: melhor um id cru do que a página
  // quebrada. Mas a transferência lê com esses mesmos decoradores e RECIFRA o resultado por cima da
  // MESMA linha — ali o fallback grava {sec_x: "sec_x"} sobre o ciphertext bom e mata o rótulo para
  // sempre. Uma corrupção de um campo, hoje detectável, viraria permanente e silenciosa.
  //
  // O caso é montado com AAD trocada: um ciphertext perfeitamente válido, cifrado com a chave certa
  // mas amarrado a OUTRO id de linha. O GCM recusa. É a forma mais próxima de bit rot / restore
  // parcial que dá pra produzir de propósito.
  //
  // Corrompe SÓ sections_label_enc, de propósito: decryptTitle roda no mesmo caminho e não tem try.
  // Corromper a linha inteira faria o `rejects` passar provando o TÍTULO, não o sidecar — a mesma
  // armadilha que já derrubou uma sentinela desta rodada.
  it("sidecar que não abre PARA a transferência, em vez de recifrar o id por cima", async () => {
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

    // corrompe: mesmo formato, mesma chave, AAD de outra linha → o GCM recusa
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

    // PASSO 1 — isola a causa: o decifrador de tela devolve {} e NÃO lança. Sem isto, o passo 2
    // poderia estar passando por falta de chave, que é outro defeito com outro conserto.
    const comCorrupcao = await row();
    await expect(
      decryptSectionLabels(h.db, fakeEnv, "sources", comCorrupcao!),
      "o pacto de tela continua valendo: degrada, não derruba",
    ).resolves.toEqual({});

    // PASSO 2 — a sentinela: o caminho que RECIFRA recusa em vez de gravar o id como rótulo.
    // Try/catch em vez de `.rejects`: no caminho de sucesso a função devolve statements do D1, que
    // são proxies RPC — o vitest tenta formatá-los pra mensagem de falha e morre com "The RPC
    // receiver does not implement the method inspect", escondendo o que de fato deu errado.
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

  it("só permite escolher alguém que já participa", async () => {
    const owner = await h.createUser("Sem atalho");
    const stranger = await h.createUser("Estranha");
    const created = await createSource(owner);
    const response = await h.request(owner.token, "POST", `/api/sources/${created.id}/transfer`, {
      to_user_id: stranger.id,
    });
    expect(response.status).toBe(422);
    expect(response.json.error).toBe("member_required");
  });

  it("não entrega um singleton quando a rotina de destino já tem o mesmo papel", async () => {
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
