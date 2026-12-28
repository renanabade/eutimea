// tests/emailVerificado.test.ts — CONTRATO das funções que só abrem com e-mail confirmado.
//
// A razão de existir: o gate mora no SERVIDOR. Esconder o botão é cortesia com quem usa, não
// segurança — quem quiser abusar chama a rota direto, e é justamente essa pessoa que o gate
// existe pra barrar. Estas rotas custam caro ou falam com o mundo de fora em nome da conta:
// buscar uma URL escolhida por quem pede (`/agenda/ics/fetch`), conversar com o Google, gastar
// inferência do Assistente e abrir uma cobrança de verdade na Stripe com o e-mail da conta.
//
// O outro lado do contrato: entrar com Google É a confirmação. Cobrar de novo seria pedir prova
// do que já foi provado — e deixaria quem só usa Google trancado pra sempre, já que essa pessoa
// nunca recebe o e-mail de confirmação.

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

/** As rotas atrás do gate, com um corpo qualquer — o middleware roda ANTES da validação. */
const PROTEGIDAS: [string, string, unknown?][] = [
  ["POST", "/api/agenda/ics/preview", { source_id: "x", content: "y" }],
  ["POST", "/api/agenda/ics/fetch", { source_id: "x", url: "https://exemplo.com/a.ics" }],
  ["POST", "/api/agenda/ics/import", { source_id: "x", content: "y", event_uids: [] }],
  ["POST", "/api/google-calendar/connect", { source_id: "x" }],
  ["POST", "/api/google-calendar/sync", {}],
  // Assinar cria CLIENTE e COBRANÇA reais na Stripe com o e-mail da conta: sem confirmação, o
  // recibo e o aviso de renovação saem daqui pra caixa de outra pessoa.
  ["POST", "/api/billing/checkout", { cycle: "monthly" }],
  ["POST", "/api/billing/portal", {}],
  // Cada mensagem do Assistente gasta inferência de verdade, e os cinco usos sem cartão são
  // exatamente o que uma conta descartável colhe de graça.
  ["POST", "/api/assistant/chat", { message: "oi", request_id: "00000000-0000-4000-8000-000000000001" }],
  ["POST", "/api/assistant/chat/stream", { message: "oi", request_id: "00000000-0000-4000-8000-000000000002" }],
];

/** O que fica FORA do gate mesmo nas mesmas famílias: é com estas rotas que a tela descobre o que
 *  falta e oferece a confirmação. Fechá-las trocaria uma explicação por uma parede muda. */
const ABERTAS: [string, string][] = [
  ["GET", "/api/billing/status"],
  ["GET", "/api/assistant/status"],
  ["GET", "/api/assistant/preferences"],
];

describe("CONTRATO · função que custa caro pede e-mail confirmado", () => {
  it("conta sem confirmar bate em 403 email_not_verified nas rotas protegidas", async () => {
    const me = await h.createUser("Sem confirmar", { emailVerified: false });
    for (const [metodo, rota, corpo] of PROTEGIDAS) {
      const r = await h.request(me.token, metodo, rota, corpo);
      expect(r.status, `${metodo} ${rota}`).toBe(403);
      expect(r.json.error, `${metodo} ${rota}`).toBe("email_not_verified");
    }
  });

  it("depois de confirmar, as mesmas rotas deixam de responder 403", async () => {
    const me = await h.createUser("Confirmado");
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), me.id)
      .run();
    await h.db.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1").bind(me.id).run();
    for (const [metodo, rota, corpo] of PROTEGIDAS) {
      const r = await h.request(me.token, metodo, rota, corpo);
      // o que vem depois do gate é problema de cada rota (404 de fonte, 400 de validação…);
      // o contrato aqui é só: NÃO é mais o gate que barra.
      expect(r.status, `${metodo} ${rota}`).not.toBe(403);
    }
  });

  it("o que a tela usa pra EXPLICAR o gate continua aberto", async () => {
    const me = await h.createUser("Sem confirmar, mas quer entender", { emailVerified: false });
    for (const [metodo, rota] of ABERTAS) {
      const r = await h.request(me.token, metodo, rota);
      expect(r.status, `${metodo} ${rota}`).toBe(200);
    }
    // e o status do Assistente diz, na mesma consulta, o que a tela precisa pra montar a saída
    expect((await h.request(me.token, "GET", "/api/assistant/status")).json.email_verified).toBe(false);
  });

  it("o uso comum do app NÃO é bloqueado por e-mail não confirmado", async () => {
    // O gate protege o que custa; criar e marcar coisa é o app funcionando. Se um dia alguém
    // pendurar requireVerifiedEmail em /sources ou /completion, este teste cai.
    const me = await h.createUser("Sem confirmar também", { emailVerified: false });
    const src = await h.request(me.token, "POST", "/api/sources", { type: "list", title: "Minha lista" });
    expect(src.status).toBe(201);
    const sid = src.json.source.id as string;
    expect(
      (await h.request(me.token, "POST", `/api/sources/${sid}/items`, { title: "item", kind: "task" })).status,
    ).toBe(201);
    expect((await h.request(me.token, "GET", "/api/sources")).status).toBe(200);
    expect((await h.request(me.token, "GET", "/api/completion?scope_prefix=")).status).toBe(200);
    // criar evento à mão continua livre — só trazer/levar calendário é que pede confirmação
    const cal = await h.request(me.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const ev = await h.request(me.token, "POST", "/api/agenda/events", {
      source_id: cal.json.source.id,
      title: "Café",
      date: "2026-08-20",
      all_day: true,
    });
    expect(ev.status).toBe(201);
  });

  it("TIRAR o próprio dado daqui nunca pede prova — nem o JSON, nem o .ics", async () => {
    // A Política promete, com estas palavras, exportar "a qualquer momento" (privacy.rights.text):
    // gatear transformaria um direito (LGPD art. 18 / GDPR art. 20) em recompensa, e prenderia
    // justamente quem quer ir embora. Não há vetor: pro dump ser caro, alguém precisa ter posto os
    // dados lá antes — conta descartável não tem o que exportar. Contra repetição existe teto de
    // requisição, que é outra coisa. Se alguém pendurar o gate aqui, este teste cai.
    const me = await h.createUser("Quer os dados de volta", { emailVerified: false });
    expect((await h.request(me.token, "GET", "/api/auth/export")).status).toBe(200);

    // o .ics é o MESMO dado que o JSON já entrega; ficou fora do gate junto (era wildcard antes)
    const cal = await h.request(me.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const ics = await h.request(me.token, "POST", "/api/agenda/ics/export", { source_id: cal.json.source.id });
    expect(ics.status).not.toBe(403);
  });
});

describe("CONTRATO · cadastro por senha só abre depois do código", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("cria a conta pendente, não entrega cookie e só abre sessão ao consumir o código enviado", async () => {
    let sent = "";
    const signup = await makeHarness({
      EMAIL: {
        send: async (message: { text: string }) => {
          sent = message.text;
          return { messageId: "email-test" };
        },
      },
    });
    try {
      const registered = await signup.request(null, "POST", "/api/auth/register", {
        email: "codigo@exemplo.com",
        password: "corrente-azul-9",
        display_name: "Código",
        locale: "pt",
      });

      expect(registered.status).toBe(201);
      expect(registered.headers.get("set-cookie"), "cadastro pendente não pode criar sessão").toBeNull();
      expect(registered.json).toMatchObject({ verification_required: true });
      const loginBeforeCode = await signup.request(null, "POST", "/api/auth/login", {
        email: "codigo@exemplo.com",
        password: "corrente-azul-9",
      });
      expect(loginBeforeCode.status, "a senha certa não pode contornar o código").toBe(403);
      expect(loginBeforeCode.headers.get("set-cookie")).toBeNull();
      expect(loginBeforeCode.json).toEqual({ error: "email_verification_required" });
      const code = sent.match(/\b\d{6}\b/)?.[0];
      expect(code, "o e-mail precisa carregar um código de seis dígitos").toBeDefined();

      const wrong = await signup.request(null, "POST", "/api/auth/verify/signup/confirm", {
        email: "codigo@exemplo.com",
        code: "000000",
      });
      expect(wrong.status).toBe(422);

      const confirmed = await signup.request(null, "POST", "/api/auth/verify/signup/confirm", {
        email: "codigo@exemplo.com",
        code,
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers.get("set-cookie"), "a sessão só nasce depois da confirmação").toContain("eut_session=");
      expect(confirmed.json.user.email_verified).toBe(true);
    } finally {
      await signup.dispose();
    }
  });

  it("cada código aceita poucos palpites por e-mail, mesmo em paralelo e vindo de IPs diferentes", async () => {
    let sent = "";
    const signup = await makeHarness({
      EMAIL: {
        send: async (message: { text: string }) => {
          sent = message.text;
          return { messageId: "email-test" };
        },
      },
    });
    try {
      await signup.request(null, "POST", "/api/auth/register", {
        email: "palpite@exemplo.com",
        password: "corrente-azul-9",
        display_name: "Palpite",
        locale: "pt",
      });
      const code = sent.match(/\b\d{6}\b/)![0];
      const wrongCodes = ["000001", "000002", "000003", "000004", "000005"].filter((guess) => guess !== code);
      const guess = (value: string, ip: string) =>
        signup.request(
          null,
          "POST",
          "/api/auth/verify/signup/confirm",
          { email: "palpite@exemplo.com", code: value },
          { "CF-Connecting-IP": ip },
        );
      await Promise.all(wrongCodes.map((value, index) => guess(value, `203.0.113.${index + 1}`)));
      const afterGuesses = await guess(code, "198.51.100.7");
      expect(afterGuesses.status, "trocar de IP não pode reabrir os palpites").not.toBe(200);
      expect(afterGuesses.headers.get("set-cookie")).toBeNull();
    } finally {
      await signup.dispose();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// O outro lado: entrar com Google É a confirmação.

function googleTokenInfo(sub: string, email: string, name: string) {
  return {
    aud: "google-client-test",
    iss: "https://accounts.google.com",
    sub,
    email,
    email_verified: "true",
    name,
    exp: String(Math.floor(Date.now() / 1000) + 300),
  };
}

describe("CONTRATO · entrar com Google já vale como e-mail confirmado", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("conta nova pelo Google nasce confirmada e usa as funções na hora", async () => {
    const hg = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-nova", "nova@example.com", "Nova"))),
    );
    try {
      const criada = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(criada.status).toBe(200);
      expect(criada.json.user.email_verified).toBe(true);
    } finally {
      await hg.dispose();
    }
  });

  it("quem já tinha conta Google SEM a marca se conserta ao entrar de novo", async () => {
    // Regressão de gente real: contas criadas antes de o Google gravar a confirmação ficariam
    // trancadas PRA SEMPRE — quem entra só com Google nunca recebe o e-mail de confirmação, então
    // não teria como destravar por nenhum caminho da tela.
    const hg = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-velha", "velha@example.com", "Velha"))),
    );
    try {
      const primeira = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      const userId = primeira.json.user.id as string;
      // simula a conta antiga: apaga a marca que o cadastro gravou
      await hg.db.prepare("UPDATE users SET email_verified_at = NULL WHERE id = ?1").bind(userId).run();

      const denovo = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(denovo.status).toBe(200);
      expect(denovo.json.user.email_verified).toBe(true);
    } finally {
      await hg.dispose();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// O cron é o único lugar do produto que escreve pra FORA por iniciativa própria.

describe("CONTRATO · o lembrete só vai pra caixa cujo dono provou ser dono", () => {
  it("manda pra conta confirmada e NÃO manda pra não confirmada", async () => {
    // As duas contas montadas IGUAIS, e a rodada é a mesma: a única diferença é a confirmação.
    // A asserção positiva é o que dá valor à negativa — sem ela, qualquer erro de montagem
    // (fuso, hora, data) faria o teste "passar" sem nunca ter mandado e-mail nenhum. Foi o que
    // aconteceu na 1ª versão: ela passava até com o furo reaberto.
    const { runReminders } = await import("../worker/reminders");
    // lembrete de 1 dia dispara na VÉSPERA: evento amanhã, rodada HOJE às 8h locais
    const hoje = new Date().toISOString().slice(0, 10);
    const amanha = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    const monta = async (nome: string, email: string, confirmada: boolean) => {
      const u = await h.createUser(nome, { emailVerified: confirmada });
      await h.db
        .prepare(
          "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret) VALUES (?1, ?2, 'password', ?3, 'x')",
        )
        .bind(crypto.randomUUID(), u.id, email)
        .run();
      await h.db
        .prepare(
          `UPDATE users SET time_zone = 'UTC', email_verified_at = ${confirmada ? "datetime('now')" : "NULL"} WHERE id = ?1`,
        )
        .bind(u.id)
        .run();
      const cal = await h.request(u.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const ev = await h.request(u.token, "POST", "/api/agenda/events", {
        source_id: cal.json.source.id,
        title: "Consulta",
        date: amanha,
        all_day: true,
        remind_days: 1,
      });
      expect(ev.status, `evento de ${nome}`).toBe(201);
      return u;
    };

    await monta("Confirmada", "confirmada@exemplo.com", true);
    await monta("Não confirmada", "vitima@exemplo.com", false);

    const enviados: string[] = [];
    const env = {
      DB: h.db,
      EMAIL: {
        send: async (message: { to: string; text: string }) => {
          enviados.push(JSON.stringify(message));
          return { messageId: "email-test" };
        },
      },
      APP_ORIGIN: "https://exemplo.com",
    } as unknown as Parameters<typeof runReminders>[0];
    // 8h LOCAIS (CONTRACTS §7); as duas contas estão em UTC.
    await runReminders(env, new Date(`${hoje}T08:00:00Z`));

    const tudo = enviados.join(" ");
    expect(tudo, "a confirmada TEM que receber — senão o teste não prova nada").toContain("confirmada@exemplo.com");
    expect(tudo, "a não confirmada não pode receber").not.toContain("vitima@exemplo.com");
  });
});
