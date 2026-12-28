// tests/accountAge.test.ts — o servidor diz QUANDO a conta nasceu, e quem decide "esta pessoa é
// nova" pergunta isso, nunca deduz de ter conteúdo.
//
// O bug que isto trava: "conta antiga" já foi adivinhado por "tem fontes?", e quem aceita convite
// de fonte compartilhada antes de entrar — ou adota a rotina do Scott — chega ao PRIMEIRO acesso
// com conteúdo pronto. Era tratado como veterano no minuto um. Sem `created_at` no payload o
// cliente não tem como distinguir, e toda tela que quiser falar com quem é novo erra de novo.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("CONTRATO · a idade da conta vem do servidor", () => {
  it("cadastro e /me devolvem created_at, e é uma data real", async () => {
    const antes = Date.now();
    const registrada = await h.request(null, "POST", "/api/auth/register", {
      email: "idade@example.com",
      password: "corrente-azul-9",
      display_name: "Idade",
      locale: "pt",
    });
    expect(registrada.status).toBe(201);

    const criadaEm = (await registeredUser(h, "idade@example.com")).created_at;
    expect(typeof criadaEm).toBe("string");

    // O SQLite grava "2026-08-11 22:28:59" (sem T nem Z): é UTC, mas Date.parse leria como hora
    // LOCAL e a conta pareceria nascer no futuro em fuso negativo — o cliente normaliza antes de
    // comparar, e aqui a asserção faz o mesmo para provar que a data é utilizável de verdade.
    const iso = criadaEm.includes("T") ? criadaEm : `${criadaEm.replace(" ", "T")}Z`;
    const t = Date.parse(iso);
    expect(Number.isFinite(t)).toBe(true);
    // nasceu agora: nem antes do início deste teste, nem depois do fim dele (1 min de folga)
    expect(t).toBeGreaterThanOrEqual(antes - 60_000);
    expect(t).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it("o /me da sessão traz o MESMO created_at do cadastro (não muda a cada leitura)", async () => {
    const user = await h.createUser("Constante");
    const um = await h.request(user.token, "GET", "/api/auth/me");
    const dois = await h.request(user.token, "GET", "/api/auth/me");
    expect(um.status).toBe(200);
    expect(typeof um.json.user.created_at).toBe("string");
    expect(dois.json.user.created_at).toBe(um.json.user.created_at);
  });

  it("§9 · a idade é a DA CONTA que pediu — uma não recebe a data da outra", async () => {
    const ana = await h.createUser("Ana");
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(ana.id).run();
    const bia = await h.createUser("Bia");

    const daAna = (await h.request(ana.token, "GET", "/api/auth/me")).json.user.created_at as string;
    const daBia = (await h.request(bia.token, "GET", "/api/auth/me")).json.user.created_at as string;

    expect(daAna).toBe("2020-01-01 00:00:00");
    expect(daBia).not.toBe(daAna);
  });
});
