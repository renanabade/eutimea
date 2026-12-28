// tests/rhythm-triggers.test.ts: FR1 ([high]): the triggers of the Rhythm's 3 moments ("after waking"/"after
// lunch"/"after dinner") were written VERBATIM IN PT by the routine-week template, for ANY account. An en/es
// account creating the Rhythm from the gallery via POST /sources/from-template saw hard-coded Portuguese, not
// editable in practice (no dedicated UI).
//
// The fix follows the SAME pact as the title (D17, CONTRACTS §8): the template stops carrying fixed text; the
// worker resolves the trigger from `users.locale` AT CREATION and writes it as DATA, never re-translated again,
// even if the account changes language later.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(() => h.dispose());

async function userWithLocale(locale: string): Promise<TestUser> {
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET locale = ?1 WHERE id = ?2").bind(locale, user.id).run();
  return user;
}

const fromTemplate = (user: TestUser, title: string) =>
  h.request(user.token, "POST", "/api/sources/from-template", {
    template_id: "routine-week",
    title,
    category_ids: [],
  });

describe("FR1: Rhythm trigger resolved by the account's language (D17/CONTRACTS §8)", () => {
  it("pt account: the 3 triggers in pt (the original text, now as stored DATA, not hardcode)", async () => {
    const user = await userWithLocale("pt");
    const r = await fromTemplate(user, "Ritmo semanal");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("após acordar");
    expect(moments.tarde.trigger).toBe("após almoço");
    expect(moments.noite.trigger).toBe("após jantar");
  });

  it("en account: the triggers come out in English, NEVER hard-coded Portuguese", async () => {
    const user = await userWithLocale("en");
    const r = await fromTemplate(user, "Weekly rhythm");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("after waking up");
    expect(moments.tarde.trigger).toBe("after lunch");
    expect(moments.noite.trigger).toBe("after dinner");
    expect(JSON.stringify(moments)).not.toMatch(/acordar|almoço|jantar/);
  });

  it("es account: the triggers come out in Spanish", async () => {
    const user = await userWithLocale("es");
    const r = await fromTemplate(user, "Ritmo semanal");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("al despertar");
    expect(moments.tarde.trigger).toBe("después de almorzar");
    expect(moments.noite.trigger).toBe("después de cenar");
  });

  it("account without a recognized locale falls back to en (same reach strategy as the rest of the app)", async () => {
    const user = await h.createUser(); // the column's default locale is 'pt': force something outside the enum
    await h.db.prepare("UPDATE users SET locale = ?1 WHERE id = ?2").bind("xx", user.id).run();
    const r = await fromTemplate(user, "Weekly rhythm");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("after waking up");
  });

  it("shared/templates.ts no longer carries the fixed pt text (the template is left without `moments`)", async () => {
    const { getTemplate } = await import("../shared/templates");
    const tpl = getTemplate("routine-week")!;
    expect(tpl.config?.moments).toBeUndefined();
    expect(JSON.stringify(tpl.config ?? {})).not.toMatch(/acordar|almoço|jantar/);
  });

  it("the stored trigger is ordinary source DATA: PATCH /sources/:id reconfigures it like any user text", async () => {
    const user = await userWithLocale("pt");
    const created = await fromTemplate(user, "Ritmo semanal");
    const sourceId = created.json.source.id as string;
    const newConfig = {
      ...created.json.source.config,
      moments: {
        manha: { trigger: "ao levantar da cama" },
        tarde: { trigger: "após o café" },
        noite: { trigger: "antes de dormir" },
      },
    };
    const patched = await h.request(user.token, "PATCH", `/api/sources/${sourceId}`, { config: newConfig });
    expect(patched.status).toBe(200);
    expect(patched.json.source.config.moments.manha.trigger).toBe("ao levantar da cama");

    // and it persists: a later GET returns the edited text, not the template original
    const reread = await h.request(user.token, "GET", "/api/sources");
    const rhythm = (
      reread.json.sources as { id: string; config: { moments?: Record<string, { trigger: string }> } }[]
    ).find((s) => s.id === sourceId)!;
    expect(rhythm.config.moments?.tarde.trigger).toBe("após o café");
  });
});
