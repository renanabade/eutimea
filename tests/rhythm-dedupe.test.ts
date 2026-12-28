// tests/rhythm-dedupe.test.ts — o Ritmo é SINGLETON (CRITERIOS §6): o worker recusa criar um 2º
// "rhythm" por usuário (auditoria #1). Prova que retry/duplo-POST do onboarding NÃO gera fonte
// rhythm órfã — a 2ª criação devolve a existente (deduped) e o D1 mantém exatamente uma.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
let user: TestUser;
let other: TestUser;

beforeAll(async () => {
  h = await makeHarness();
  user = await h.createUser();
  other = await h.createUser();
});
afterAll(() => h.dispose());

const rhythmBody = {
  type: "rhythm",
  title: "Ritmo semanal",
  color: "var(--cat-1)",
  config: { occurrence_granularity: "week" },
  category_ids: [],
};

describe("rhythm — dedupe defensivo do worker (singleton, CONTRACTS §9 / CRITERIOS §6)", () => {
  it("um 2º POST /sources rhythm NÃO cria outra fonte — devolve a existente (deduped)", async () => {
    const first = await h.request(user.token, "POST", "/api/sources", rhythmBody);
    expect(first.status).toBe(201);
    const firstId = first.json.source.id as string;

    // Retry (rede caiu no meio do onboarding, usuário clicou de novo): mesmo body outra vez.
    const second = await h.request(user.token, "POST", "/api/sources", rhythmBody);
    expect(second.status).toBe(200); // não-201: nada foi criado
    expect(second.json.deduped).toBe(true);
    expect(second.json.source.id).toBe(firstId); // reusa a MESMA fonte

    // Terceiro, por garantia (duplo-clique triplo).
    await h.request(user.token, "POST", "/api/sources", rhythmBody);

    const row = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(row?.n).toBe(1); // exatamente UM rhythm, nunca órfãos
  });

  it("o dedupe é por usuário: outra conta cria o seu próprio rhythm (escopo user_id, §9)", async () => {
    const mine = await h.request(other.token, "POST", "/api/sources", rhythmBody);
    expect(mine.status).toBe(201); // conta nova, sem rhythm ainda → cria de fato
    const otherCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(other.id)
      .first<{ n: number }>();
    expect(otherCount?.n).toBe(1); // o dedupe de user não afetou other
    const userCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(userCount?.n).toBe(1); // e user segue com exatamente um
  });

  it("fontes NÃO-singleton (ex.: list) seguem podendo repetir", async () => {
    const listBody = { type: "list", title: "Lista", category_ids: [] };
    const a = await h.request(user.token, "POST", "/api/sources", listBody);
    const b = await h.request(user.token, "POST", "/api/sources", listBody);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.json.source.id).not.toBe(b.json.source.id);
  });
});
