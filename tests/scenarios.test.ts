// tests/scenarios.test.ts: CONTRACT of switchable routines (routine profiles). What we prove: (1) DEPLOY = NO-OP:
// whoever already uses it (active NULL, sources NULL) changes nothing; (2) creating/switching/deleting a routine
// stamps and returns the right sources; (3) §9 across accounts.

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

describe("CONTRACT · deploying routines is a NO-OP (existing users do not change)", () => {
  it("sources are born with scenario_id NULL and all appear; no extra routine exists", async () => {
    const u = await h.createUser("Veterano");
    await newSource(u, "list", "Compras");
    await newSource(u, "cycle", "A casa");
    const all = await sources(u);
    expect(all.length).toBe(2);
    expect(all.every((s) => s.scenario_id === null)).toBe(true); // implicit Routine 1
    const scen = await h.request(u.token, "GET", "/api/scenarios");
    expect(scen.status).toBe(200);
    expect((scen.json.scenarios as unknown[]).length).toBe(0); // Routine 1 is not a row
  });
});

describe("CONTRACT · create/switch/delete routine", () => {
  it("creating 'Viagem' (blank) activates it; a new source falls into Travel; the base stays NULL", async () => {
    const u = await h.createUser("Viajante");
    const casa = await newSource(u, "cycle", "A casa"); // Routine 1 (NULL)
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    expect(create.status).toBe(201);
    const viagemId = create.json.scenario.id as string;

    // now active = Travel: a new source is stamped Travel
    const mala = await newSource(u, "list", "Mala");
    const all = await sources(u);
    expect(all.find((s) => s.id === mala)?.scenario_id).toBe(viagemId);
    expect(all.find((s) => s.id === casa)?.scenario_id).toBe(null); // Home stays in Routine 1, intact

    // switch back to Routine 1
    const back = await h.request(u.token, "PATCH", "/api/scenarios/active/set", { scenario_id: null });
    expect(back.status).toBe(200);
    // a new source now falls in the base again
    const item = await newSource(u, "list", "Padaria");
    expect((await sources(u)).find((s) => s.id === item)?.scenario_id).toBe(null);
  });

  it("calendar, note and free timetable are GLOBAL even with a routine active (scenario_id NULL)", async () => {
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

  it("duplicate clones the active routine into the new routine; Scott's mode no longer exists", async () => {
    const u = await h.createUser("Clonador");
    await newSource(u, "cycle", "A casa");
    await newSource(u, "workout", "Treino");
    const dup = await h.request(u.token, "POST", "/api/scenarios", { name: "Cópia", mode: "duplicate", today: TODAY });
    expect(dup.status).toBe(201);
    const dupId = dup.json.scenario.id as string;
    const afterDup = await sources(u);
    // the new routine has copies of Home and Workout (stamped in it)
    expect(afterDup.filter((s) => s.scenario_id === dupId && s.type === "cycle").length).toBe(1);
    // GET /sources does not list Workout (retired in the 2026-11 redesign): the copy is checked in the database.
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

  it("duplicate takes the AREAS along: the cloned source is not born loose at the root", async () => {
    const u = await h.createUser("Organizado");
    // Area is global to the account (categories has no scenario_id): duplicating has to RECREATE the link pointing
    // to the SAME Area, otherwise the new routine comes out disorganized and the feature's promise ("the same
    // routine, another lens") breaks.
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
    // the clone lives in the SAME Area as the original, not in a copy, and not loose
    expect((clone as unknown as { category_ids: string[] }).category_ids).toEqual([catId]);
    // and the Area was not duplicated along the way
    const cats = await h.request(u.token, "GET", "/api/categories");
    expect((cats.json.categories as { name: string }[]).filter((x) => x.name === "Casa").length).toBe(1);
  });

  it("duplicate remaps the link to the cloned source and preserves a global target of the same account", async () => {
    const u = await h.createUser("Vínculos duplicados");
    // The board comes before the target in ordering. This proves the ID map must be complete before any config is
    // serialized; a single-pass remapping keeps failing.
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
    // GET /sources does not list Workout (retired): the clone is read from the database.
    const workoutClone =
      (await h.db
        .prepare("SELECT id FROM sources WHERE type = 'workout' AND scenario_id = ?1")
        .bind(scenarioId)
        .first<{ id: string }>()) ?? undefined;
    expect(boardClone).toBeDefined();
    expect(workoutClone).toBeDefined();
    expect(workoutClone!.id).not.toBe(workoutId); // reverse proof: never reuses the old identity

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
    // Calendar is global and does not go into the clone. Since it still belongs to the same account, the external
    // link stays valid and deliberate instead of being erased.
    expect(links[sectionByLabel.get("Agenda")!]).toBe(calendarId);
  });

  it("deleting the routine returns the exclusive sources to Routine 1 (nothing disappears)", async () => {
    const u = await h.createUser("Apagador");
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    const viagemId = create.json.scenario.id as string;
    const mala = await newSource(u, "list", "Mala"); // stamped in Travel

    const del = await h.request(u.token, "DELETE", `/api/scenarios/${viagemId}`);
    expect(del.status).toBe(200);
    // the Suitcase did not disappear: it went back to Routine 1 (scenario_id NULL)
    const all = await sources(u);
    expect(all.find((s) => s.id === mala)?.scenario_id).toBe(null);
    expect((await h.request(u.token, "GET", "/api/scenarios")).json.scenarios.length).toBe(0);
  });
});

describe("CONTRACT §9 · a routine is scoped by account", () => {
  it("does not rename, delete or activate another account's routine", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const create = await h.request(a.token, "POST", "/api/scenarios", { name: "Minha", mode: "blank", today: TODAY });
    const aScen = create.json.scenario.id as string;
    expect((await h.request(b.token, "PATCH", `/api/scenarios/${aScen}`, { name: "hack" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/scenarios/${aScen}`)).status).toBe(404);
    expect((await h.request(b.token, "PATCH", "/api/scenarios/active/set", { scenario_id: aScen })).status).toBe(404);
  });
});

describe("CONTRACT · move a source between routines (PATCH scenario_id)", () => {
  it("moves a source to another routine and back to Routine 1; §9 blocks someone else's routine", async () => {
    const u = await h.createUser("Mover");
    const casa = await newSource(u, "cycle", "A casa"); // Routine 1 (NULL)
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    const viagemId = create.json.scenario.id as string;
    // goes back to Routine 1 so Home appears in the Edit equivalent
    await h.request(u.token, "PATCH", "/api/scenarios/active/set", { scenario_id: null });

    // move a casa pra Viagem
    const mv = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: viagemId });
    expect(mv.status).toBe(200);
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(viagemId);
    // moves back to Routine 1 (null)
    const back = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: null });
    expect(back.status).toBe(200);
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(null);

    // §9: does not move into ANOTHER user's routine
    const other = await h.createUser("Outro");
    const otherScen = (
      await h.request(other.token, "POST", "/api/scenarios", { name: "Dele", mode: "blank", today: TODAY })
    ).json.scenario.id;
    const bad = await h.request(u.token, "PATCH", `/api/sources/${casa}`, { scenario_id: otherScen });
    expect(bad.status).toBe(422); // invalid_scenario
    expect((await sources(u)).find((s) => s.id === casa)?.scenario_id).toBe(null); // did not change
  });
});

// --- GUARD: the Tasks board is PER ROUTINE, whoever reads has to read the active routine ---
// Production bug (user report, 2026-08-05): the person created a task from the Today card, clicked "See the board"
// and the task was not there. Today always respected the active routine (TodayPage filters by matchScenario); but
// the /tasks tab, the Areas portal and the source link looked only for `type === "tasks"` and took the FIRST of the
// list, which comes ORDER BY position, that is, the Routine 1 board. In a routine other than the base, writing and
// reading landed on different boards. Nothing was lost; it vanished from view.
//
// The rule now lives in one place (src/features/tasks/primary.ts) and it is what this test pins down.
describe("GUARDA · quadro de Tarefas segue a rotina ativa", () => {
  it("two routines = two boards; the primary of each is its own, not the first of the list", async () => {
    const u = await h.createUser("Guilherme");
    // Routine 1 (base): the board is born with scenario_id NULL and the lowest position
    const quadroBase = await newSource(u, "tasks", "Tarefas");
    // Routine 2 activates itself when created
    const create = await h.request(u.token, "POST", "/api/scenarios", { name: "Viagem", mode: "blank", today: TODAY });
    expect(create.status).toBe(201);
    const viagemId = create.json.scenario.id as string;
    const quadroViagem = await newSource(u, "tasks", "Tarefas");

    const all = (await sources(u)) as unknown as Source[];
    const quadros = all.filter((s) => s.type === "tasks");
    expect(quadros.length).toBe(2); // the singleton is PER ROUTINE, not per account

    // with Travel on, the board is Travel's: the base one is first in the list and does NOT count
    expect(primaryTaskSource(all, viagemId)?.id).toBe(quadroViagem);
    // and going back to Routine 1 (active = null), the board is the base one
    expect(primaryTaskSource(all, null)?.id).toBe(quadroBase);
  });

  it("a board shared with me is never the primary (the /tasks tab is mine)", async () => {
    const dono = await h.createUser("Dona");
    const meu = await h.createUser("Convidado");
    const all = [
      { id: "compartilhado", type: "tasks", hidden: false, scenario_id: null, shared_role: "member" },
      { id: "meu", type: "tasks", hidden: false, scenario_id: null },
    ] as unknown as Source[];
    expect(primaryTaskSource(all, null)?.id).toBe("meu");
    // and with no board of its own at all, returns null, the signal for /tasks to create this routine's board
    expect(primaryTaskSource([all[0]!], null)).toBe(null);
    expect(dono.id).not.toBe(meu.id);
  });

  it("a routine without a board returns null even if there is a board in ANOTHER routine", async () => {
    const all = [{ id: "base", type: "tasks", hidden: false, scenario_id: null }] as unknown as Source[];
    expect(primaryTaskSource(all, "outra-rotina")).toBe(null);
  });

  it("a hidden board does not count", async () => {
    const all = [{ id: "escondido", type: "tasks", hidden: true, scenario_id: null }] as unknown as Source[];
    expect(primaryTaskSource(all, null)).toBe(null);
  });
});
