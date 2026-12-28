// tests/scenarios.test.ts — CONTRATO das rotinas trocáveis (perfis de rotina).
// O que provamos: (1) DEPLOY = NO-OP — quem já usa (active NULL, fontes NULL) não muda nada;
// (2) criar/trocar/apagar rotina carimba e devolve as fontes certas; (3) §9 entre contas.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { primaryTaskSource } from "@/features/tasks/primary";
import type { Source } from "@shared/types";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const TODAY = "2026-07-14";
async function sources(u: TestUser) {
  const r = await h.request(u.token, "GET", "/api/sources?include_retired=1");
  expect(r.status).toBe(200);
  return r.json.sources as { id: string; type: string; title: string; scenario_id: string | null }[];
}
async function newSource(u: TestUser, type: string, title: string) {
  const r = await h.request(u.token, "POST", "/api/sources", { type, title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}

describe("CONTRATO · deploy das rotinas é NO-OP (quem já usa não muda)", () => {
  it("fontes nascem com scenario_id NULL e aparecem todas; nenhuma rotina extra existe", async () => {
    const u = await h.createUser("Veterano");
    await newSource(u, "list", "Compras");
    await newSource(u, "cycle", "A casa");
    const all = await sources(u);
    expect(all.length).toBe(2);
    expect(all.every((s) => s.scenario_id === null)).toBe(true); // Rotina 1 implícita
    const scen = await h.request(u.token, "GET", "/api/scenarios");
    expect(scen.status).toBe(200);
    expect((scen.json.scenarios as unknown[]).length).toBe(0); // Rotina 1 não é linha
  });
});

describe("CONTRATO · criar/trocar/apagar rotina", () => {
  it("criar 'Viagem' (blank) ativa ela; fonte nova cai na Viagem; a base fica NULL", async () => {
    const u = await h.createUser("Viajante");
    const casa = await newSource(u, "cycle", "A casa"); // Rotina 1 (NULL)
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    expect(create.status).toBe(201);
    const viagemId = create.json.scenario.id as string;

    // agora ativa = Viagem: fonte nova carimba Viagem
    const mala = await newSource(u, "list", "Mala");
    const all = await sources(u);
    expect(all.find((s) => s.id === mala)?.scenario_id).toBe(viagemId);
    expect(all.find((s) => s.id === casa)?.scenario_id).toBe(null); // a casa fica na Rotina 1, intacta

    // trocar de volta pra Rotina 1
    const back = await h.request(u.token, "PATCH", "/api/scenarios/active/set", { scenario_id: null });
    expect(back.status).toBe(200);
    // fonte nova agora cai na base de novo
    const item = await newSource(u, "list", "Padaria");
    expect((await sources(u)).find((s) => s.id === item)?.scenario_id).toBe(null);
  });

  it("calendar, note e grade livre são GLOBAIS mesmo com uma rotina ativa (scenario_id NULL)", async () => {
    const u = await h.createUser("Global");
    await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    const cal = await newSource(u, "calendar", "Agenda");
    const note = await newSource(u, "note", "Caderno");
    const timetable = await newSource(u, "timetable", "Turnos");
    const all = await sources(u);
    expect(all.find((s) => s.id === cal)?.scenario_id).toBe(null); // global
    expect(all.find((s) => s.id === note)?.scenario_id).toBe(null); // global
    expect(all.find((s) => s.id === timetable)?.scenario_id).toBe(null); // global
  });

  it("duplicate clona a rotina ativa na rotina nova; o modo do Scott não existe mais", async () => {
    const u = await h.createUser("Clonador");
    await newSource(u, "cycle", "A casa");
    await newSource(u, "workout", "Treino");
    const dup = await h.request(u.token, "POST", "/api/scenarios", { name: "Cópia", mode: "duplicate", today: TODAY });
    expect(dup.status).toBe(201);
    const dupId = dup.json.scenario.id as string;
    const afterDup = await sources(u);
    // a rotina nova tem cópias da casa e do treino (carimbadas nela)
    expect(afterDup.filter((s) => s.scenario_id === dupId && s.type === "cycle").length).toBe(1);
    // GET /sources não lista Treino (aposentado na reforma de 2026-11): a cópia se confere no banco.
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE scenario_id = ?1 AND type = 'workout'")
          .bind(dupId)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);

    const scott = await h.request(u.token, "POST", "/api/scenarios", { name: "Do Scott", mode: "scott", today: TODAY });
    expect(scott.status).toBe(400);
    expect((await h.request(u.token, "GET", "/api/demo/sources")).status).toBe(404);
  });

  it("duplicate leva as ÁREAS junto — a fonte clonada não nasce solta na raiz", async () => {
    const u = await h.createUser("Organizado");
    // Área é global à conta (categories não tem scenario_id): duplicar tem que RECRIAR o vínculo
    // apontando pra MESMA Área, senão a rotina nova sai desorganizada e a promessa do recurso
    // ("a mesma rotina, outra lente") quebra.
    const cat = await h.request(u.token, "POST", "/api/categories", { name: "Casa" });
    expect(cat.status).toBe(201);
    const catId = cat.json.category.id as string;
    const src = await h.request(u.token, "POST", "/api/sources", {
      type: "cycle",
      title: "A casa",
      category_ids: [catId],
    });
    expect(src.status).toBe(201);
    expect(src.json.source.category_ids).toEqual([catId]);

    const dup = await h.request(u.token, "POST", "/api/scenarios", { name: "Cópia", mode: "duplicate", today: TODAY });
    expect(dup.status).toBe(201);
    const dupId = dup.json.scenario.id as string;

    const clone = (await sources(u)).find((s) => s.scenario_id === dupId && s.type === "cycle");
    expect(clone).toBeDefined();
    // o clone mora na MESMA Área da original — não numa cópia, e não solto
    expect((clone as unknown as { category_ids: string[] }).category_ids).toEqual([catId]);
    // e a Área não foi duplicada no caminho
    const cats = await h.request(u.token, "GET", "/api/categories");
    expect((cats.json.categories as { name: string }[]).filter((x) => x.name === "Casa").length).toBe(1);
  });

  it("duplicate remapeia vínculo para a fonte clonada e preserva alvo global da mesma conta", async () => {
    const u = await h.createUser("Vínculos duplicados");
    // O quadro vem antes do alvo na ordenação. Isso prova que o mapa de IDs precisa estar completo
    // antes de qualquer config ser serializado; um remapeamento de uma passagem continua falhando.
    const boardId = await newSource(u, "tasks", "Tarefas");
    const workoutId = await newSource(u, "workout", "Treino");
    const calendarId = await newSource(u, "calendar", "Agenda");
    const linked = await h.request(u.token, "PATCH", `/api/sources/${boardId}`, {
      config: {
        sections: ["Treino", "Agenda"],
        section_source_links: { Treino: workoutId, Agenda: calendarId },
      },
    });
    expect(linked.status).toBe(200);

    const duplicated = await h.request(u.token, "POST", "/api/scenarios", {
      name: "Cópia vinculada",
      mode: "duplicate",
      today: TODAY,
    });
    expect(duplicated.status).toBe(201);
    const scenarioId = duplicated.json.scenario.id as string;

    const all = (await h.request(u.token, "GET", "/api/sources?include_retired=1")).json.sources as Array<{
      id: string;
      type: string;
      scenario_id: string | null;
      config: { sections?: Array<{ id: string; label: string }>; section_source_links?: Record<string, string> };
    }>;
    const boardClone = all.find((source) => source.type === "tasks" && source.scenario_id === scenarioId);
    // GET /sources não lista Treino (aposentado): o clone se lê no banco.
    const workoutClone =
      (await h.db
        .prepare("SELECT id FROM sources WHERE type = 'workout' AND scenario_id = ?1")
        .bind(scenarioId)
        .first<{ id: string }>()) ?? undefined;
    expect(boardClone).toBeDefined();
    expect(workoutClone).toBeDefined();
    expect(workoutClone!.id).not.toBe(workoutId); // prova reversa: nunca reutiliza a identidade antiga

    const sectionByLabel = new Map((boardClone!.config.sections ?? []).map((section) => [section.label, section.id]));
    const links = boardClone!.config.section_source_links ?? {};
    const clonedTargetId = links[sectionByLabel.get("Treino")!];
    expect(clonedTargetId).toBe(workoutClone!.id);
    expect(
      (
        await h.db
          .prepare("SELECT scenario_id FROM sources WHERE id = ?1")
          .bind(clonedTargetId)
          .first<{ scenario_id: string }>()
      )?.scenario_id,
    ).toBe(scenarioId);
    // Agenda é global e não entra no clone. Como continua pertencendo à mesma conta, o vínculo
    // externo permanece válido e consciente em vez de ser apagado.
    expect(links[sectionByLabel.get("Agenda")!]).toBe(calendarId);
  });

  it("apagar a rotina devolve as fontes exclusivas pra Rotina 1 (nada some)", async () => {
    const u = await h.createUser("Apagador");
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    const viagemId = create.json.scenario.id as string;
    const mala = await newSource(u, "list", "Mala"); // carimbada na Viagem

    const del = await h.request(u.token, "DELETE", `/api/scenarios/${viagemId}`);
    expect(del.status).toBe(200);
    // a Mala não sumiu: voltou pra Rotina 1 (scenario_id NULL)
    const all = await sources(u);
    expect(all.find((s) => s.id === mala)?.scenario_id).toBe(null);
    expect((await h.request(u.token, "GET", "/api/scenarios")).json.scenarios.length).toBe(0);
  });
});

describe("CONTRATO §9 · rotina é escopada por conta", () => {
  it("não renomeia, apaga nem ativa a rotina de outro", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const create = await h.request(a.token, "POST", "/api/scenarios", { name: "Minha", mode: "blank", today: TODAY });
    const aScen = create.json.scenario.id as string;
    expect((await h.request(b.token, "PATCH", `/api/scenarios/${aScen}`, { name: "hack" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/scenarios/${aScen}`)).status).toBe(404);
    expect((await h.request(b.token, "PATCH", "/api/scenarios/active/set", { scenario_id: aScen })).status).toBe(404);
  });
});

describe("CONTRATO · mover fonte entre rotinas (PATCH scenario_id)", () => {
  it("move uma fonte pra outra rotina e de volta pra Rotina 1; §9 barra rotina alheia", async () => {
    const u = await h.createUser("Mover");
    const casa = await newSource(u, "cycle", "A casa"); // Rotina 1 (NULL)
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    const viagemId = create.json.scenario.id as string;
    // volta pra Rotina 1 pra a casa aparecer no Editar-equivalente
    await h.request(u.token, "PATCH", "/api/scenarios/active/set", { scenario_id: null });

    // move a casa pra Viagem
    const mv = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: viagemId });
    expect(mv.status).toBe(200);
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(viagemId);
    // move de volta pra Rotina 1 (null)
    const back = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: null });
    expect(back.status).toBe(200);
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(null);

    // §9: não move pra uma rotina de OUTRO usuário
    const other = await h.createUser("Outro");
    const otherScen = (
      await h.request(other.token, "POST", "/api/scenarios", { name: "Dele", mode: "blank", today: TODAY })
    ).json.scenario.id;
    const bad = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: otherScen });
    expect(bad.status).toBe(422); // invalid_scenario
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(null); // não mudou
  });
});

// ---------------------------------------------------------------------------
// GUARDA · o quadro de Tarefas é POR ROTINA — quem lê tem que ler a rotina ativa.
//
// Bug de produção (relato de usuário, 2026-08-05): a pessoa criava tarefa pelo card do Hoje,
// clicava em "Ver o quadro" e a tarefa não estava lá. O Hoje sempre respeitou a rotina ativa
// (TodayPage filtra por matchScenario); já a aba /tasks, o portal de Áreas e o vínculo de fonte
// procuravam só por `type === "tasks"` e ficavam com a PRIMEIRA da lista — que vem ORDER BY
// position, ou seja o quadro da Rotina 1. Numa rotina que não fosse a base, escrever e ler
// caíam em quadros diferentes. Nada se perdia; sumia da vista.
//
// A regra agora mora num lugar só (src/features/tasks/primary.ts) e é ela que este teste prende.
// ---------------------------------------------------------------------------
describe("GUARDA · quadro de Tarefas segue a rotina ativa", () => {
  it("duas rotinas = dois quadros; o primário de cada uma é o dela, não o primeiro da lista", async () => {
    const u = await h.createUser("Guilherme");
    // Rotina 1 (base): o quadro nasce com scenario_id NULL e position mais baixa
    const quadroBase = await newSource(u, "tasks", "Tarefas");
    // Rotina 2 ativa a si mesma ao ser criada
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    expect(create.status).toBe(201);
    const viagemId = create.json.scenario.id as string;
    const quadroViagem = await newSource(u, "tasks", "Tarefas");

    const all = (await sources(u)) as unknown as Source[];
    const quadros = all.filter((s) => s.type === "tasks");
    expect(quadros.length).toBe(2); // o singleton é POR ROTINA, não por conta

    // com a Viagem no ar, o quadro é o da Viagem — o da base é o primeiro da lista e NÃO vale
    expect(primaryTaskSource(all, viagemId)?.id).toBe(quadroViagem);
    // e voltando pra Rotina 1 (active = null), o quadro é o da base
    expect(primaryTaskSource(all, null)?.id).toBe(quadroBase);
  });

  it("quadro compartilhado comigo nunca é o primário (a aba /tasks é a minha)", async () => {
    const dono = await h.createUser("Dona");
    const meu = await h.createUser("Convidado");
    const all = [
      { id: "compartilhado", type: "tasks", hidden: false, scenario_id: null, shared_role: "member" },
      { id: "meu", type: "tasks", hidden: false, scenario_id: null },
    ] as unknown as Source[];
    expect(primaryTaskSource(all, null)?.id).toBe("meu");
    // e sem quadro próprio nenhum, devolve null — o sinal pro /tasks criar o desta rotina
    expect(primaryTaskSource([all[0]!], null)).toBe(null);
    expect(dono.id).not.toBe(meu.id);
  });

  it("rotina sem quadro devolve null mesmo havendo quadro em OUTRA rotina", async () => {
    const all = [{ id: "base", type: "tasks", hidden: false, scenario_id: null }] as unknown as Source[];
    expect(primaryTaskSource(all, "outra-rotina")).toBe(null);
  });

  it("quadro escondido não conta", async () => {
    const all = [{ id: "escondido", type: "tasks", hidden: true, scenario_id: null }] as unknown as Source[];
    expect(primaryTaskSource(all, null)).toBe(null);
  });
});
