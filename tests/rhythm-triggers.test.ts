// tests/rhythm-triggers.test.ts — FR1 (CHECKLIST_ANALISE, [alta]): os triggers dos 3 momentos do
// Ritmo ("após acordar"/"após almoço"/"após jantar") eram gravados VERBATIM EM PT pelo template
// routine-week, pra QUALQUER conta — uma conta en/es que criasse o Ritmo pela galeria via
// POST /sources/from-template via português cravado, não-editável na prática (sem UI dedicada).
//
// O conserto segue o MESMO pacto do título (D17, CONTRACTS §8): o template deixa de carregar o
// texto fixo; o worker resolve o trigger pelo `users.locale` NA CRIAÇÃO e grava como DADO —
// nunca mais re-traduzido, mesmo se a conta trocar de idioma depois.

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

describe("FR1 — trigger do Ritmo resolvido pelo idioma da conta (D17/CONTRACTS §8)", () => {
  it("conta pt: os 3 triggers em pt (o texto original, agora como DADO gravado, não hardcode)", async () => {
    const user = await userWithLocale("pt");
    const r = await fromTemplate(user, "Ritmo semanal");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("após acordar");
    expect(moments.tarde.trigger).toBe("após almoço");
    expect(moments.noite.trigger).toBe("após jantar");
  });

  it("conta en: os triggers saem em inglês — NUNCA português cravado", async () => {
    const user = await userWithLocale("en");
    const r = await fromTemplate(user, "Weekly rhythm");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("after waking up");
    expect(moments.tarde.trigger).toBe("after lunch");
    expect(moments.noite.trigger).toBe("after dinner");
    expect(JSON.stringify(moments)).not.toMatch(/acordar|almoço|jantar/);
  });

  it("conta es: os triggers saem em espanhol", async () => {
    const user = await userWithLocale("es");
    const r = await fromTemplate(user, "Ritmo semanal");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("al despertar");
    expect(moments.tarde.trigger).toBe("después de almorzar");
    expect(moments.noite.trigger).toBe("después de cenar");
  });

  it("conta sem locale reconhecido cai em en (mesma estratégia de alcance do resto do app)", async () => {
    const user = await h.createUser(); // locale default da coluna é 'pt' — força algo fora do enum
    await h.db.prepare("UPDATE users SET locale = ?1 WHERE id = ?2").bind("xx", user.id).run();
    const r = await fromTemplate(user, "Weekly rhythm");
    expect(r.status).toBe(201);
    const moments = r.json.source.config.moments as Record<string, { trigger: string }>;
    expect(moments.manha.trigger).toBe("after waking up");
  });

  it("shared/templates.ts não carrega mais o texto pt fixo (o template fica sem `moments`)", async () => {
    const { getTemplate } = await import("../shared/templates");
    const tpl = getTemplate("routine-week")!;
    expect(tpl.config?.moments).toBeUndefined();
    expect(JSON.stringify(tpl.config ?? {})).not.toMatch(/acordar|almoço|jantar/);
  });

  it("o trigger gravado é DADO comum da fonte — PATCH /sources/:id reconfigura como qualquer texto do usuário", async () => {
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

    // e persiste: um GET subsequente devolve o texto editado, não o original do template
    const reread = await h.request(user.token, "GET", "/api/sources");
    const rhythm = (
      reread.json.sources as { id: string; config: { moments?: Record<string, { trigger: string }> } }[]
    ).find((s) => s.id === sourceId)!;
    expect(rhythm.config.moments?.tarde.trigger).toBe("após o café");
  });
});
