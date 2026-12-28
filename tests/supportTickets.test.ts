// tests/supportTickets.test.ts — CONTRATO da central de suporte:
//   1. Usuário autenticado cria, lista, lê e responde chamados próprios (escopo estrito por user_id).
//   2. Outra conta leva 404 ao ler ou responder chamado alheio (§9).
//   3. Mod lê a fila, responde (inclusive com cópia por e-mail opcional) e encerra; chamado fechado recusa resposta (409).
//   4. Formulário público (/api/public/support/tickets) grava sem sessão e respeita Turnstile quando configurado.
//   5. Apagar conta remove chamados e mensagens dela do banco.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function makeModUser() {
  const mod = await h.createUser("Suporte");
  await h.db.batch([
    h.db.prepare("UPDATE users SET role = 'mod' WHERE id = ?1").bind(mod.id),
    h.db
      .prepare(
        "INSERT INTO auth_identities (id,user_id,provider,provider_uid,email) VALUES (?1,?2,'password','dono@interno.test','dono@interno.test')",
      )
      .bind(`mod-id-${mod.id}`, mod.id),
  ]);
  return mod;
}

describe("central de suporte (chamados)", () => {
  it("cria, lista, isola entre contas e permite diálogo até encerramento", async () => {
    const ana = await h.createUser("Ana Suporte");
    const bia = await h.createUser("Bia Outra");
    const mod = await makeModUser();

    const createRes = await h.request(ana.token, "POST", "/api/support/tickets", {
      category: "bug",
      subject: "Calendário não atualiza",
      message: "Ao abrir o Hoje depois de editar no Google, o evento antigo ainda aparece.",
      app_context: JSON.stringify({ platform: "web", locale: "pt" }),
    });
    expect(createRes.status).toBe(201);
    const created = createRes.json.ticket;
    expect(created.protocol).toMatch(/^EUT-[A-Z2-9]{6}$/);
    expect(created.status).toBe("open");
    expect(created.subject).toBe("Calendário não atualiza");

    // Lista da Ana mostra o chamado; da Bia fica vazia; Bia leva 404 no detalhe/resposta.
    const anaList = await h.request(ana.token, "GET", "/api/support/tickets");
    expect(anaList.status).toBe(200);
    expect(anaList.json.tickets).toHaveLength(1);
    expect(anaList.json.tickets[0].id).toBe(created.id);

    const biaList = await h.request(bia.token, "GET", "/api/support/tickets");
    expect(biaList.json.tickets).toHaveLength(0);
    expect((await h.request(bia.token, "GET", `/api/support/tickets/${created.id}`)).status).toBe(404);
    expect(
      (
        await h.request(bia.token, "POST", `/api/support/tickets/${created.id}/messages`, {
          body: "Tentando responder chamado alheio",
        })
      ).status,
    ).toBe(404);

    // Usuário comum leva 404 nas rotas do /mod.
    expect((await h.request(ana.token, "GET", "/api/mod/tickets")).status).toBe(404);

    // Mod vê fila, contagem, detalhe e responde (mudando status para waiting_user).
    const modList = await h.request(mod.token, "GET", "/api/mod/tickets");
    expect(modList.status).toBe(200);
    expect(modList.json.counts.open).toBeGreaterThanOrEqual(1);
    expect(modList.json.tickets.some((t: { id: string }) => t.id === created.id)).toBe(true);

    const modReply = await h.request(mod.token, "POST", `/api/mod/tickets/${created.id}/reply`, {
      body: "Já ajustamos a fila de sincronização. Pode confirmar se normalizou?",
      status: "waiting_user",
      notify_email: false,
    });
    expect(modReply.status).toBe(201);
    expect(modReply.json.status).toBe("waiting_user");

    // Ana responde e o chamado volta automaticamente para open.
    const userReply = await h.request(ana.token, "POST", `/api/support/tickets/${created.id}/messages`, {
      body: "Sim, agora apareceu certinho por aqui!",
    });
    expect(userReply.status).toBe(201);
    expect(userReply.json.status).toBe("open");

    const detail = await h.request(ana.token, "GET", `/api/support/tickets/${created.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.messages).toHaveLength(3);
    expect(detail.json.messages.map((m: { author_role: string }) => m.author_role)).toEqual([
      "user",
      "support",
      "user",
    ]);

    // Mod encerra chamado; resposta posterior da usuária é bloqueada com 409.
    const closeRes = await h.request(mod.token, "PATCH", `/api/mod/tickets/${created.id}/status`, {
      status: "closed",
    });
    expect(closeRes.status).toBe(200);
    expect(closeRes.json.status).toBe("closed");
    expect(closeRes.json.resolved_at).toBeTruthy();

    const blockedReply = await h.request(ana.token, "POST", `/api/support/tickets/${created.id}/messages`, {
      body: "Mais uma mensagem depois de fechado",
    });
    expect(blockedReply.status).toBe(409);
    expect(blockedReply.json.error).toBe("ticket_closed");
  });

  it("formulário público valida entrada, exige captcha se configurado e grava chamado sem conta", async () => {
    const bad = await h.request(null, "POST", "/api/public/support/tickets", {
      email: "invalido",
      category: "account",
      subject: "Oi",
      message: "curto",
    });
    expect(bad.status).toBe(400);

    const blocked = await h.requestWithEnv(
      { TURNSTILE_SECRET_KEY: "segredo-de-teste" },
      null,
      "POST",
      "/api/public/support/tickets",
      {
        email: "sem.acesso@example.test",
        name: "Carlos",
        category: "account",
        subject: "Não recebi código de acesso",
        message: "Tentei entrar duas vezes hoje e o código não chegou na caixa de entrada.",
        locale: "pt",
      },
    );
    expect(blocked.status).toBe(422);

    const ok = await h.request(null, "POST", "/api/public/support/tickets", {
      email: "  Sem.Acesso@example.test ",
      name: "Carlos",
      category: "account",
      subject: "Não recebi código de acesso",
      message: "Tentei entrar duas vezes hoje e o código não chegou na caixa de entrada.",
      locale: "pt",
    });
    expect(ok.status).toBe(201);
    expect(ok.json.protocol).toMatch(/^EUT-[A-Z2-9]{6}$/);

    const row = await h.db
      .prepare("SELECT user_id, contact_email, contact_name FROM support_tickets WHERE protocol = ?1")
      .bind(ok.json.protocol)
      .first<{ user_id: string | null; contact_email: string | null; contact_name: string | null }>();
    expect(row).toEqual({
      user_id: null,
      contact_email: "sem.acesso@example.test",
      contact_name: "Carlos",
    });
  });

  it("apagar conta remove chamados e mensagens dela do D1", async () => {
    const res = await h.request(null, "POST", "/api/auth/register", {
      email: "apagar-suporte@example.test",
      password: "corrente-azul-9",
      display_name: "Lucas",
      locale: "pt",
    });
    expect(res.status).toBe(201);
    await h.confirmSignup("apagar-suporte@example.test");
    const login = await h.request(null, "POST", "/api/auth/login", {
      email: "apagar-suporte@example.test",
      password: "corrente-azul-9",
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const token = cookie.replace(/^eut_session=/, "");

    const t = await h.request(token, "POST", "/api/support/tickets", {
      category: "other",
      subject: "Dúvida antes de excluir",
      message: "Só testando a exclusão completa dos dados do chamado na conta.",
    });
    expect(t.status).toBe(201);
    const ticketId = t.json.ticket.id as string;

    const del = await h.request(token, "DELETE", "/api/auth/me", {
      current_password: "corrente-azul-9",
    });
    expect(del.status).toBe(200);

    const remainingTicket = await h.db
      .prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE id = ?1")
      .bind(ticketId)
      .first<{ n: number }>();
    const remainingMsgs = await h.db
      .prepare("SELECT COUNT(*) AS n FROM support_ticket_messages WHERE ticket_id = ?1")
      .bind(ticketId)
      .first<{ n: number }>();
    expect(remainingTicket?.n ?? 0).toBe(0);
    expect(remainingMsgs?.n ?? 0).toBe(0);
  });
});
