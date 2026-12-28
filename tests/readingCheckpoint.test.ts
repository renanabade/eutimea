import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function book(owner: TestUser) {
  const source = await h.request(owner.token, "POST", "/api/sources", { type: "reading_list", title: "Leituras" });
  expect(source.status).toBe(201);
  const item = await h.request(owner.token, "POST", `/api/sources/${source.json.source.id}/items`, {
    title: "Duna",
    kind: "book",
  });
  expect(item.status).toBe(201);
  return { sourceId: source.json.source.id as string, itemId: item.json.item.id as string };
}

describe("checkpoint Leituras · acompanhamento e leitura diária", () => {
  it("aggregates only personal tracks from currently accessible sources", async () => {
    const owner = await h.createUser("Acervo sintético");
    const member = await h.createUser("Participante sintética");
    const { sourceId, itemId } = await book(owner);
    const own = await h.request(owner.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`);
    await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`);
    const theirs = await h.request(member.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "paused",
    });
    const mine = await h.request(owner.token, "GET", "/api/reading/tracks");
    expect(mine.status).toBe(200);
    expect(mine.json.tracks.map((t: { id: string }) => t.id)).toEqual([own.json.track.id]);
    expect(
      (await h.request(member.token, "GET", "/api/reading/tracks")).json.tracks.map((t: { id: string }) => t.id),
    ).toEqual([theirs.json.track.id]);
    await h.db.prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2").bind(sourceId, member.id).run();
    expect((await h.request(member.token, "GET", "/api/reading/tracks")).json.tracks).toEqual([]);
  });
  it("Li hoje é idempotente por pessoa e livro e não finaliza o acompanhamento", async () => {
    const reader = await h.createUser("Leitora diária");
    const { sourceId, itemId } = await book(reader);

    const started = await h.request(reader.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    expect(started.status).toBe(201);
    const trackId = started.json.track.id as string;

    expect((await h.request(reader.token, "POST", `/api/reading/tracks/${trackId}/today`, { page: 42 })).status).toBe(
      200,
    );
    expect((await h.request(reader.token, "POST", `/api/reading/tracks/${trackId}/today`, { page: 42 })).status).toBe(
      200,
    );

    const tracks = await h.request(reader.token, "GET", `/api/reading/sources/${sourceId}/tracks`);
    expect(tracks.status).toBe(200);
    expect(tracks.json.tracks).toMatchObject([
      { id: trackId, item_id: itemId, status: "reading", progress_page: 42, today: true, daily_entries: 1 },
    ]);
  });

  it("somente Finalizar livro encerra um acompanhamento e uma releitura conserva o anterior", async () => {
    const reader = await h.createUser("Leitora de releitura");
    const { sourceId, itemId } = await book(reader);
    const first = await h.request(reader.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const firstId = first.json.track.id as string;

    expect((await h.request(reader.token, "POST", `/api/reading/tracks/${firstId}/finish`, {})).status).toBe(200);
    const reread = await h.request(reader.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    expect(reread.status).toBe(201);

    const tracks = await h.request(reader.token, "GET", `/api/reading/sources/${sourceId}/tracks`);
    expect(tracks.json.tracks).toMatchObject([
      { id: reread.json.track.id, status: "reading" },
      { id: firstId, status: "finished" },
    ]);
    expect(tracks.json.tracks).toHaveLength(2);
  });

  it("não reabre um acompanhamento finalizado: releitura sempre cria uma nova linha", async () => {
    const reader = await h.createUser("Leitora imutável");
    const { sourceId, itemId } = await book(reader);
    const started = await h.request(reader.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const trackId = started.json.track.id as string;
    expect((await h.request(reader.token, "POST", `/api/reading/tracks/${trackId}/finish`, {})).status).toBe(200);

    const reopened = await h.request(reader.token, "PATCH", `/api/reading/tracks/${trackId}`, { status: "reading" });
    expect(reopened.status).toBe(409);
    const tracks = await h.request(reader.token, "GET", `/api/reading/sources/${sourceId}/tracks`);
    expect(tracks.json.tracks).toMatchObject([{ id: trackId, status: "finished" }]);
  });

  it("leituras compartilhadas registram Li hoje por pessoa", async () => {
    const owner = await h.createUser("Dona da estante");
    const member = await h.createUser("Leitora convidada");
    const { sourceId, itemId } = await book(owner);
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`);
    expect(invite.status).toBe(201);
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`)).status).toBe(201);

    const ownerTrack = await h.request(owner.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const memberTrack = await h.request(member.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    await h.request(owner.token, "POST", `/api/reading/tracks/${ownerTrack.json.track.id}/today`, {});
    await h.request(member.token, "POST", `/api/reading/tracks/${memberTrack.json.track.id}/today`, {});

    const ownerTracks = await h.request(owner.token, "GET", `/api/reading/sources/${sourceId}/tracks`);
    const memberTracks = await h.request(member.token, "GET", `/api/reading/sources/${sourceId}/tracks`);
    expect(ownerTracks.json.tracks).toMatchObject([{ id: ownerTrack.json.track.id, today: true, daily_entries: 1 }]);
    expect(memberTracks.json.tracks).toMatchObject([{ id: memberTrack.json.track.id, today: true, daily_entries: 1 }]);
  });

  it("exporta os dados pessoais de leitura e a exclusão os remove por FK", async () => {
    const reader = await h.createUser("Leitora exportável");
    const { sourceId, itemId } = await book(reader);
    const started = await h.request(reader.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const trackId = started.json.track.id as string;
    await h.request(reader.token, "POST", `/api/reading/tracks/${trackId}/today`, { page: 12 });

    const exported = await h.request(reader.token, "GET", "/api/auth/export");
    expect(exported.json.reading_tracks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: trackId, user_id: reader.id })]),
    );
    expect(exported.json.reading_daily_entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ track_id: trackId, user_id: reader.id, page: 12 })]),
    );

    expect(
      (await h.request(reader.token, "DELETE", "/api/auth/me", {}, { "X-Eutimea-Account": reader.id })).status,
    ).toBe(200);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_tracks WHERE user_id=?1")
          .bind(reader.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(0);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_daily_entries WHERE user_id=?1")
          .bind(reader.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(0);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_track_sync_versions WHERE owner_id=?1")
          .bind(reader.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(0);
  });

  it("a exclusão de membro compartilhado não deixa versões ou recibos com seu ID", async () => {
    const owner = await h.createUser("Dona compartilhada");
    const member = await h.createUser("Membro apagado");
    const { sourceId, itemId } = await book(owner);
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`);
    await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`);
    const started = await h.request(member.token, "POST", `/api/reading/items/${itemId}/tracks`, {
      source_id: sourceId,
      status: "reading",
    });
    const trackId = started.json.track.id as string;
    const dailyId = `${trackId}|2026-09-15`;
    expect(
      (
        await h.request(
          member.token,
          "POST",
          "/api/reading/sync/push",
          {
            type: "daily.set",
            operation_id: crypto.randomUUID(),
            id: dailyId,
            source_id: sourceId,
            base_version: null,
            data: { track_id: trackId, local_date: "2026-09-15" },
          },
          { "X-Reading-Account": member.id },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_sync_receipts WHERE user_id=?1")
          .bind(member.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(1);

    expect(
      (await h.request(member.token, "DELETE", "/api/auth/me", {}, { "X-Eutimea-Account": member.id })).status,
    ).toBe(200);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_track_sync_versions WHERE owner_id=?1")
          .bind(member.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(0);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM reading_sync_receipts WHERE user_id=?1")
          .bind(member.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(0);
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) count FROM sources WHERE id=?1 AND user_id=?2")
          .bind(sourceId, owner.id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(1);
  });
});
