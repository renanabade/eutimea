// tests/rhythmStreakRota.test.ts — a sequência do Ritmo pela ROTA real, com D1 de verdade.
//
// O núcleo (tests/rhythmStreak.test.ts) prova a REGRA. Este arquivo prova o que só o banco pode
// provar: que a sequência é reconstruída do `completion_log` existente — sem tabela nova, sem
// migration, sem backfill —, que ela é escopada por conta (CONTRACTS §9) e que quem decide qual
// dia é hoje é o SERVIDOR, pelo fuso da conta.
//
// O harness sobe D1 VAZIO, então tudo que este teste afirma sobre "histórico" ele semeia à mão —
// exatamente como o dado existiria numa conta antiga, porque a chave é a mesma que o motor grava.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
import { weekOccurrenceKey, fromIso, isoDate } from "../shared/occurrence";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const TZ = "America/Sao_Paulo";
const hojeEm = (tz: string) => new Date().toLocaleDateString("en-CA", { timeZone: tz });

/** Cria uma fonte de ritmo com N itens "todo dia", nascidos há muito tempo. */
async function ritmoCom(userId: string, itens: string[], nascidoEm = "2020-01-01 00:00:00") {
  const sourceId = randomUUID();
  await h.db
    .prepare(
      `INSERT INTO sources (id, user_id, type, title, config_json, position)
     VALUES (?1, ?2, 'rhythm', 'Ritmo', '{"occurrence_granularity":"week"}', 0)`,
    )
    .bind(sourceId, userId)
    .run();
  const ids: string[] = [];
  for (const titulo of itens) {
    const id = randomUUID();
    ids.push(id);
    await h.db
      .prepare(
        `INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at)
       VALUES (?1, ?2, ?3, ?4, '{}', 0, ?5)`,
      )
      .bind(id, sourceId, userId, titulo, nascidoEm)
      .run();
  }
  return { sourceId, ids };
}

/** Marca `ids` no dia `iso` com a MESMA chave que o motor grava — é o que torna o histórico real. */
async function marcar(userId: string, sourceId: string, iso: string, ids: string[]) {
  const d = fromIso(iso);
  for (const id of ids) {
    const key = sourceKey(sourceId, weekOccurrenceKey(d, d.getDay()), id);
    await h.db
      .prepare(
        `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 1, datetime('now'), datetime('now'))`,
      )
      .bind(key, userId, sourceId, weekOccurrenceKey(d, d.getDay()))
      .run();
  }
}

function diasAtras(n: number, tz = TZ): string[] {
  const hoje = fromIso(hojeEm(tz));
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - i, 12);
    out.push(isoDate(d));
  }
  return out;
}

describe("CONTRATO · GET /completion/rhythm-streak", () => {
  it("reconstrói o histórico de uma conta ANTIGA só das chaves já gravadas", async () => {
    const u = await h.createUser("Veterana", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["acordar", "ler"]);
    for (const dia of diasAtras(6)) await marcar(u.id, sourceId, dia, ids);

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(200);
    expect(r.json.current).toBe(6);
    expect(r.json.best).toBe(6);
    expect(r.json.today).toEqual({ programmed: 2, done: 2 });
  });

  it("dia parcial corta a sequência; hoje em aberto não corta", async () => {
    const u = await h.createUser("Parcial", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["a", "b"]);
    const [d1, d2, d3, hoje] = diasAtras(4);
    await marcar(u.id, sourceId, d1!, ids);
    await marcar(u.id, sourceId, d2!, [ids[0]!]); // parcial
    await marcar(u.id, sourceId, d3!, ids);
    void hoje; // hoje fica em aberto de propósito

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.json.current).toBe(1); // só o dia anterior a hoje; o parcial cortou antes dele
    expect(r.json.today).toEqual({ programmed: 2, done: 0 });
  });

  it("conta sem marca nenhuma responde zero — sem erro e sem placar", async () => {
    const u = await h.createUser("Nova", { timeZone: TZ });
    const { sourceId } = await ritmoCom(u.id, ["a"]);
    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ current: 0, best: 0 });
  });

  it("§9 · a sequência de outra conta não vaza nem como número", async () => {
    const dona = await h.createUser("Dona", { timeZone: TZ });
    const alheia = await h.createUser("Alheia", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(dona.id, ["a"]);
    for (const dia of diasAtras(5)) await marcar(dona.id, sourceId, dia, ids);

    const r = await h.request(alheia.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(404);
    expect(r.json.current).toBeUndefined();
  });

  it("fonte que não é ritmo é recusada (a sequência não existe fora do Ritmo)", async () => {
    const u = await h.createUser("Lista", { timeZone: TZ });
    const sourceId = randomUUID();
    await h.db
      .prepare(
        `INSERT INTO sources (id, user_id, type, title, config_json, position)
       VALUES (?1, ?2, 'list', 'Compras', '{}', 0)`,
      )
      .bind(sourceId, u.id)
      .run();
    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(422);
  });

  it("item criado HOJE não cobra o passado — adicionar hábito não mata a sequência", async () => {
    const u = await h.createUser("Cresce", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["antigo"]);
    for (const dia of diasAtras(8)) await marcar(u.id, sourceId, dia, ids);

    // um item novo, nascido agora, e já marcado hoje
    const novo = randomUUID();
    await h.db
      .prepare(
        `INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at)
       VALUES (?1, ?2, ?3, 'novo', '{}', 1, datetime('now'))`,
      )
      .bind(novo, sourceId, u.id)
      .run();
    await marcar(u.id, sourceId, hojeEm(TZ), [novo]);

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.json.current, "o hábito novo cobrou dias em que não existia").toBe(8);
  });

  it("quem decide o dia é o SERVIDOR, pelo fuso da conta — não o cliente", async () => {
    // Kiritimati (UTC+14) e Niue (UTC-11) somam 25h de diferença: em boa parte do dia elas estão
    // em datas civis diferentes. Duas contas com o MESMO histórico gravado na data local de cada
    // uma têm que responder pela SUA data, sem o cliente mandar nada.
    const leste = await h.createUser("Leste", { timeZone: "Pacific/Kiritimati" });
    const oeste = await h.createUser("Oeste", { timeZone: "Pacific/Niue" });
    for (const [u, tz] of [
      [leste, "Pacific/Kiritimati"],
      [oeste, "Pacific/Niue"],
    ] as const) {
      const { sourceId, ids } = await ritmoCom(u.id, ["a"]);
      for (const dia of diasAtras(3, tz)) await marcar(u.id, sourceId, dia, ids);
      const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
      expect(r.status).toBe(200);
      expect(r.json.current, `${tz}: a sequência não fechou no fuso da conta`).toBe(3);
    }
  });

  it("reconhece cada dia uma vez, conserva marcos e melhor sequência e permite ocultar só a apresentação", async () => {
    const u = await h.createUser("Acumulado", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["a"]);
    const dates = diasAtras(7);
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(u.id).run();
    // Os dias que já passaram vêm do histórico; o de hoje é marcado pela rota, que grava o dia
    // completo junto da marca (o GET só reconhece dia já fechado).
    for (const day of dates.slice(0, -1)) await marcar(u.id, sourceId, day, ids);
    const todayDate = fromIso(dates.at(-1)!);
    expect(
      (
        await h.request(u.token, "POST", "/api/completion/toggle", {
          source_key: sourceKey(sourceId, weekOccurrenceKey(todayDate, todayDate.getDay()), ids[0]!),
          done: true,
        })
      ).status,
    ).toBe(200);

    const first = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(first.json).toMatchObject({ current: 7, best: 7, recognized_days: 7, new_milestones: [7] });
    expect(first.json.week).toHaveLength(7);
    expect(first.json.considered_since).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const today = fromIso(dates.at(-1)!);
    await h.db
      .prepare("UPDATE completion_log SET done=0 WHERE user_id=?1 AND source_id=?2 AND scope_key=?3")
      .bind(u.id, sourceId, weekOccurrenceKey(today, today.getDay()))
      .run();
    const repeated = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(repeated.json).toMatchObject({ best: 7, recognized_days: 7, new_milestones: [] });
    expect(repeated.json.milestones.map((item: { days: number }) => item.days)).toEqual([7]);

    const prefs = await h.request(u.token, "PATCH", "/api/auth/me", {
      rhythm_progress_hidden: true,
      rhythm_celebrations_hidden: true,
    });
    expect(prefs.json.user).toMatchObject({ rhythm_progress_hidden: true, rhythm_celebrations_hidden: true });
    const hidden = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(hidden.json).toMatchObject({ progress_hidden: true, celebrations_hidden: true, recognized_days: 7 });
    const exported = await h.request(u.token, "GET", "/api/auth/export");
    expect(exported.json.rhythm_day_recognitions).toHaveLength(7);
    expect(exported.json.rhythm_milestones.map((item: { days: number }) => item.days)).toEqual([7]);
    expect((await h.request(u.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
    expect(
      (await h.db.prepare("SELECT * FROM rhythm_day_recognitions WHERE user_id=?1").bind(u.id).all()).results,
    ).toEqual([]);
  });
});
