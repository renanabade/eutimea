// tests/waitlist.test.ts — a lista de espera do app de celular (/app · POST /api/waitlist).
//
// O que este arquivo trava:
//   1. É PÚBLICA. Quem quer ser avisado do app ainda não tem conta — se um dia alguém pendurar
//      requireAuth aí, a página vira um formulário que só funciona pra quem já está dentro.
//   2. Uma pessoa, uma linha. Mandar de novo (trocou de celular, lembrou do WhatsApp) ATUALIZA;
//      sem isso a lista vira uma pilha de duplicatas e ninguém consegue usar.
//   3. Canal sem contato não é canal: escolher WhatsApp e deixar o campo vazio volta a 'email'.
//   4. A leitura é do MOD e só dele: e-mail e telefone de gente que nem conta tem são o dado mais
//      sensível que a tabela guarda.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

/** Cada teste fala de um IP próprio. O `rateLimit` guarda a janela num Map de MÓDULO (não morre
 *  entre testes do mesmo arquivo), então sem isto os últimos envios virariam 429 — um 429 que não
 *  diz nada sobre a rota, só sobre a ordem em que os testes rodaram. */
let ipSeq = 0;
function fromNewIp(): Record<string, string> {
  ipSeq += 1;
  return { "CF-Connecting-IP": `203.0.113.${ipSeq}` };
}

describe("lista de espera do app (/api/waitlist)", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it("aceita sem sessão nenhuma — é a pessoa que ainda NÃO tem conta", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "Alguem@Exemplo.com ",
        platform: "android",
        contact_channel: "whatsapp",
        contact: "(71) 90000-0000",
        locale: "pt",
      },
      fromNewIp(),
    );
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });

    const row = await h.db
      .prepare("SELECT email, contact, contact_channel, platform, locale FROM app_waitlist")
      .first<{ email: string; contact: string; contact_channel: string; platform: string; locale: string }>();
    // e-mail normalizado (sem espaço, minúsculo): é ele que garante uma pessoa por linha
    expect(row).toMatchObject({
      email: "alguem@exemplo.com",
      contact: "(71) 90000-0000",
      contact_channel: "whatsapp",
      platform: "android",
      locale: "pt",
    });
  });

  it("mandar de novo atualiza a MESMA linha, nunca duplica", async () => {
    const first = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "pessoa@exemplo.com",
        platform: "android",
        contact_channel: "email",
      },
      fromNewIp(),
    );
    expect(first.status).toBe(200);

    const again = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "PESSOA@exemplo.com",
        platform: "ios",
        contact_channel: "instagram",
        contact: "@perfil",
      },
      fromNewIp(),
    );
    expect(again.status).toBe(200);

    const rows = await h.db.prepare("SELECT platform, contact, contact_channel FROM app_waitlist").all<{
      platform: string;
      contact: string | null;
      contact_channel: string;
    }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ platform: "ios", contact: "@perfil", contact_channel: "instagram" });
  });

  it("canal escolhido sem contato nenhum volta a ser e-mail", async () => {
    await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "vazio@exemplo.com",
        platform: "both",
        contact_channel: "whatsapp",
        contact: "   ",
      },
      fromNewIp(),
    );
    const row = await h.db
      .prepare("SELECT contact, contact_channel FROM app_waitlist WHERE email = 'vazio@exemplo.com'")
      .first<{ contact: string | null; contact_channel: string }>();
    expect(row).toMatchObject({ contact: null, contact_channel: "email" });
  });

  it("recusa e-mail inválido e sistema que não existe", async () => {
    const badEmail = await h.request(null, "POST", "/api/waitlist", { email: "isto-nao-e-email" }, fromNewIp());
    expect(badEmail.status).toBe(400);
    const badPlatform = await h.request(
      null,
      "POST",
      "/api/waitlist",
      { email: "ok@exemplo.com", platform: "windows-phone" },
      fromNewIp(),
    );
    expect(badPlatform.status).toBe(400);
  });

  // --- "qual celular você usa?" saiu da PORTA e virou pergunta da CONFIRMAÇÃO (migração 0044) ---

  it("entra na lista SEM dizer o sistema — a porta não cobra essa decisão", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "sem.sistema@exemplo.com",
        contact_channel: "email",
      },
      fromNewIp(),
    );
    expect(res.status).toBe(200);
    const row = await h.db
      .prepare("SELECT platform FROM app_waitlist WHERE email = 'sem.sistema@exemplo.com'")
      .first<{ platform: string | null }>();
    // NULL é a verdade ("não informou") — nunca um valor inventado
    expect(row?.platform).toBeNull();
  });

  it("a confirmação completa o sistema depois, sem captcha e sem criar linha nova", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "depois@exemplo.com" }, fromNewIp());

    const ok = await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      {
        email: "DEPOIS@exemplo.com",
        platform: "ios",
      },
      fromNewIp(),
    );
    expect(ok.status).toBe(200);
    const row = await h.db
      .prepare("SELECT platform FROM app_waitlist WHERE email = 'depois@exemplo.com'")
      .first<{ platform: string }>();
    expect(row?.platform).toBe("ios");

    // e-mail que não está na lista NÃO vira linha: senão isto seria porta dos fundos pra entrar
    // na lista sem passar pelo Turnstile
    const fantasma = await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      {
        email: "nunca.entrou@exemplo.com",
        platform: "android",
      },
      fromNewIp(),
    );
    expect(fantasma.status).toBe(200); // resposta uniforme: não conta quem está na lista
    const total = await h.db.prepare("SELECT COUNT(*) AS n FROM app_waitlist").first<{ n: number }>();
    expect(total?.n).toBe(1);
  });

  it("mandar o formulário de novo não apaga o sistema que a confirmação já gravou", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "mantem@exemplo.com" }, fromNewIp());
    await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      { email: "mantem@exemplo.com", platform: "both" },
      fromNewIp(),
    );
    await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "mantem@exemplo.com",
        contact_channel: "telegram",
        contact: "@perfil",
      },
      fromNewIp(),
    );

    const row = await h.db
      .prepare("SELECT platform, contact FROM app_waitlist WHERE email = 'mantem@exemplo.com'")
      .first<{ platform: string; contact: string }>();
    expect(row).toMatchObject({ platform: "both", contact: "@perfil" });
  });

  it("a lista só abre pro mod — conta comum leva a mesma porta fechada do resto do painel", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "alguem@exemplo.com", platform: "ios" }, fromNewIp());

    const comum = await h.createUser("Pessoa");
    const negado = await h.request(comum.token, "GET", "/api/mod/waitlist");
    expect(negado.status).toBe(404);

    const mod = await h.createUser("Dona");
    await h.db.batch([
      h.db.prepare("UPDATE users SET role = 'mod' WHERE id = ?1").bind(mod.id),
      h.db
        .prepare(
          "INSERT INTO auth_identities (id,user_id,provider,provider_uid,email) VALUES ('waitlist-mod-identity',?1,'password','dono@interno.test','dono@interno.test')",
        )
        .bind(mod.id),
    ]);
    const ok = await h.request(mod.token, "GET", "/api/mod/waitlist");
    expect(ok.status).toBe(200);
    expect(ok.json.waitlist).toHaveLength(1);
    expect(ok.json.waitlist[0]).toMatchObject({ email: "alguem@exemplo.com", platform: "ios" });
  });

  it("com TURNSTILE_SECRET_KEY no ambiente, envio sem token de captcha não entra", async () => {
    const res = await h.requestWithEnv(
      { TURNSTILE_SECRET_KEY: "segredo-de-teste" },
      null,
      "POST",
      "/api/waitlist",
      { email: "robo@exemplo.com", platform: "android" },
      fromNewIp(),
    );
    expect(res.status).toBe(422);
    expect(res.json.error).toBe("captcha_failed");
    const count = await h.db.prepare("SELECT COUNT(*) AS n FROM app_waitlist").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});
