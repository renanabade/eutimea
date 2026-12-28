// tests/reminders.test.ts — lembrete de evento por e-mail, de ponta a ponta.
//
// Cobre as três camadas: a regra pura (shared/reminder.ts), o formato que viaja entre apps
// (VALARM no shared/ics.ts) e o cron que de fato manda (worker/reminders.ts), incluindo o que
// ele promete NÃO fazer: não insistir, não avisar o passado, não acordar ninguém de madrugada.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { dueOccurrences, parseRemindDays, reminderDay, reminderWindow, shiftDay } from "@shared/reminder";
import { parseIcs, serializeIcs, remindDaysFromTrigger, triggerFromRemindDays } from "@shared/ics";
import { runReminders, localNow } from "../worker/reminders";
import { reminderEmail } from "../worker/lib/email";
import { APP_LOCALES } from "@/i18n";
import type { Env } from "../worker/env";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

// ---------------------------------------------------------------------------
// A regra pura
// ---------------------------------------------------------------------------
describe("reminder · quando o lembrete vence", () => {
  it("a antecedência recua o dia do disparo", () => {
    expect(reminderDay("2026-08-10", 0)).toBe("2026-08-10");
    expect(reminderDay("2026-08-10", 1)).toBe("2026-08-09");
    expect(reminderDay("2026-08-10", 2)).toBe("2026-08-08");
  });

  it("atravessa virada de mês e ano sem se perder", () => {
    expect(reminderDay("2026-09-01", 2)).toBe("2026-08-30");
    expect(reminderDay("2027-01-01", 2)).toBe("2026-12-30");
    expect(shiftDay("2028-03-01", -1)).toBe("2028-02-29"); // bissexto
  });

  it("só a ocorrência cujo disparo cai HOJE entra", () => {
    const occurrences = ["2026-08-05", "2026-08-06", "2026-08-07", "2026-08-12"];
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 0 })).toEqual(["2026-08-05"]);
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 1 })).toEqual(["2026-08-06"]);
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 2 })).toEqual(["2026-08-07"]);
  });

  it("ocorrência que já passou NUNCA vira e-mail atrasado", () => {
    // com remind_days 0, um evento de ontem teria "disparo ontem" — e mesmo assim não sai hoje
    expect(dueOccurrences("2026-08-05", { occurrences: ["2026-08-04"], remindDays: 0 })).toEqual([]);
    expect(dueOccurrences("2026-08-05", { occurrences: ["2026-07-01"], remindDays: 2 })).toEqual([]);
  });

  it("a janela cobre a maior antecedência oferecida e nada além", () => {
    expect(reminderWindow("2026-08-05")).toEqual({ from: "2026-08-05", to: "2026-08-07" });
  });

  it("só aceita as antecedências que a interface oferece", () => {
    expect(parseRemindDays(0)).toBe(0);
    expect(parseRemindDays(2)).toBe(2);
    for (const lixo of [3, -1, 1.5, null, undefined, "1", NaN, {}]) {
      expect(parseRemindDays(lixo)).toBe(null);
    }
  });
});

// ---------------------------------------------------------------------------
// O fuso — a parte que decide se alguém acorda com o celular às 3 da manhã
// ---------------------------------------------------------------------------
describe("reminder · o disparo é às 8h LOCAIS (CONTRACTS §7)", () => {
  it("a mesma hora UTC é hora diferente em cada fuso", () => {
    const utcNoon = new Date("2026-08-05T12:00:00Z");
    expect(localNow(utcNoon, "UTC")!.hour).toBe(12);
    expect(localNow(utcNoon, "America/Sao_Paulo")!.hour).toBe(9); // UTC-3
    expect(localNow(utcNoon, "Asia/Tokyo")!.hour).toBe(21); // UTC+9
  });

  it("o DIA local também muda com o fuso — é ele que decide o 'hoje' da conta", () => {
    const lateUtc = new Date("2026-08-05T02:00:00Z");
    expect(localNow(lateUtc, "UTC")!.day).toBe("2026-08-05");
    expect(localNow(lateUtc, "America/Sao_Paulo")!.day).toBe("2026-08-04"); // ainda ontem lá
  });

  it("sem fuso confiável NÃO inventa um: devolve null e o cron cala a boca", () => {
    const t = new Date("2026-08-05T12:00:00Z");
    // Este teste guarda a decisão de 2026-08-14. O default antigo era UTC, e UTC aqui é a hora
    // errada disfarçada de fato: pra uma conta brasileira, "8h UTC" chega às 5h da manhã.
    // Se alguém trocar isto de volta por um fallback, tem que ser um fuso ESCOLHIDO e assumido.
    expect(localNow(t, null)).toBeNull(); // nunca foi salvo
    expect(localNow(t, "Nao/Existe")).toBeNull(); // salvo, porém corrompido
  });
});

// ---------------------------------------------------------------------------
// VALARM — o lembrete tem que sobreviver à mudança de app
// ---------------------------------------------------------------------------
describe("reminder · VALARM (RFC 5545) leva e traz o lembrete", () => {
  it("escreve o TRIGGER que os outros apps entendem", () => {
    expect(triggerFromRemindDays(0)).toBe("-PT0S");
    expect(triggerFromRemindDays(1)).toBe("-P1D");
    expect(triggerFromRemindDays(2)).toBe("-P2D");
  });

  it("lê o TRIGGER alheio aproximando pra escolha mais próxima", () => {
    expect(remindDaysFromTrigger("-PT15M")).toBe(0); // o default do Google vira "no dia"
    expect(remindDaysFromTrigger("-PT0S")).toBe(0);
    expect(remindDaysFromTrigger("-PT10H")).toBe(0);
    expect(remindDaysFromTrigger("-P1D")).toBe(1);
    expect(remindDaysFromTrigger("-PT24H")).toBe(1);
    expect(remindDaysFromTrigger("-P2D")).toBe(2);
    expect(remindDaysFromTrigger("-P1W")).toBe(2); // mais longe que oferecemos: entra no maior
  });

  it("alarme DEPOIS do início não é lembrete daqui", () => {
    expect(remindDaysFromTrigger("PT30M")).toBe(null);
    expect(remindDaysFromTrigger("P1D")).toBe(null);
    expect(remindDaysFromTrigger("")).toBe(null);
    expect(remindDaysFromTrigger("nem duração é")).toBe(null);
  });

  it("round-trip: exporta com VALARM e reimporta com o mesmo lembrete", () => {
    const ics = serializeIcs(
      [
        {
          uid: "e1@eutimea",
          title: "Dentista",
          date: "2026-08-10",
          start_time: "14:30",
          end_time: "15:30",
          all_day: false,
          recurrence: null,
          remind_days: 2,
        },
      ],
      "eutimea",
    );
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).toContain("TRIGGER:-P2D");
    expect(ics).toContain("END:VALARM");

    const back = parseIcs(ics);
    expect(back.events[0]!.remind_days).toBe(2);
    expect(back.events[0]!.title).toBe("Dentista"); // §8: o título volta verbatim
  });

  it("evento sem lembrete não ganha VALARM nenhum", () => {
    const ics = serializeIcs(
      [
        {
          uid: "e2@eutimea",
          title: "Almoço",
          date: "2026-08-10",
          start_time: null,
          end_time: null,
          all_day: true,
          recurrence: null,
        },
      ],
      "eutimea",
    );
    expect(ics).not.toContain("VALARM");
    expect(parseIcs(ics).events[0]!.remind_days).toBe(null);
  });
});

// ---------------------------------------------------------------------------
// O e-mail em TODOS os idiomas da casa
//
// A guarda amarra o template à lista de idiomas do APP (APP_LOCALES): quando entrar um sétimo
// idioma, este teste quebra antes de alguém receber um lembrete meio em pt e meio no idioma
// dele. Sem isso, a i18n do front cresce e o e-mail fica pra trás em silêncio — que é o tipo de
// buraco que só aparece quando o usuário reclama.
// ---------------------------------------------------------------------------
describe("reminder · o e-mail fala os 6 idiomas da casa", () => {
  it("cada idioma tem assunto e corpo próprios, sem sobra de português", () => {
    const assuntos = new Set<string>();
    for (const locale of APP_LOCALES) {
      for (const daysAhead of [0, 1, 2] as const) {
        const mail = reminderEmail({ title: "Dentista", date: "2026-08-10", time: "14:30", daysAhead }, locale);
        expect(mail.subject.trim().length).toBeGreaterThan(0);
        expect(mail.text.trim().length).toBeGreaterThan(0);
        expect(mail.text).toContain("Dentista"); // §8: título verbatim, nunca traduzido
        expect(mail.text).toContain("14:30");
        // nenhum idioma pode cair no texto do vizinho
        if (locale !== "pt") expect(mail.subject).not.toBe("Lembrete: Dentista");
      }
      assuntos.add(reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, locale).subject);
    }
    expect(assuntos.size).toBe(APP_LOCALES.length); // 6 assuntos distintos, um por idioma
  });

  it("as três antecedências dizem coisas diferentes em cada idioma", () => {
    for (const locale of APP_LOCALES) {
      const frases = [0, 1, 2].map(
        (d) => reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: d as 0 | 1 | 2 }, locale).text,
      );
      expect(new Set(frases).size).toBe(3); // hoje / amanhã / depois de amanhã
    }
  });

  // Idioma que não falamos cai em INGLÊS, igual ao front (fallbackLng: "en"). Decisão do autor
  // 2026-08-05 — antes o worker caía em português e ficava fora de passo com a interface.
  it("idioma desconhecido ou ausente cai em inglês, nunca em corpo vazio", () => {
    for (const lixo of ["ja", "zz", "", null, undefined]) {
      const mail = reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, lixo);
      expect(mail.subject).toBe("Reminder: X");
      expect(mail.text).toContain("It's today.");
    }
  });

  it("evento de dia inteiro não inventa horário nenhum", () => {
    for (const locale of APP_LOCALES) {
      const mail = reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, locale);
      expect(mail.text).not.toMatch(/\d{2}:\d{2}/);
    }
  });
});

// ---------------------------------------------------------------------------
// A rota — guardar e tirar a escolha
// ---------------------------------------------------------------------------
async function calendarSource(u: TestUser) {
  const r = await h.request(u.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}

describe("reminder · a escolha se guarda e se tira", () => {
  it("cria com lembrete, lê de volta, e tirar é mandar null", async () => {
    const u = await h.createUser("Agenda");
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Dentista",
      date: "2026-08-10",
      start_time: "14:30",
      end_time: "15:30",
      remind_days: 2,
    });
    expect(created.status).toBe(201);
    expect(created.json.event.remind_days).toBe(2);
    const id = created.json.event.id as string;

    const changed = await h.request(u.token, "PATCH", `/api/agenda/events/${id}`, { remind_days: 0 });
    expect(changed.status).toBe(200);
    expect(changed.json.event.remind_days).toBe(0);

    const removed = await h.request(u.token, "PATCH", `/api/agenda/events/${id}`, { remind_days: null });
    expect(removed.status).toBe(200);
    expect(removed.json.event.remind_days).toBe(null);
  });

  it("evento nasce SEM lembrete quando ninguém pede (é o normal)", async () => {
    const u = await h.createUser("Sem lembrete");
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Café",
      date: "2026-08-10",
    });
    expect(created.json.event.remind_days).toBe(null);
  });

  it("antecedência fora do que a interface oferece é recusada pelo schema", async () => {
    const u = await h.createUser("Fora");
    const src = await calendarSource(u);
    const bad = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Daqui a um mês",
      date: "2026-09-10",
      remind_days: 30,
    });
    expect(bad.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// O cron
// ---------------------------------------------------------------------------
/** Conta com e-mail e fuso — o cron precisa dos dois pra existir. */
async function mailUser(name: string, email: string, timeZone: string): Promise<TestUser> {
  const u = await h.createUser(name);
  await h.db.prepare("UPDATE users SET time_zone = ?1, locale = 'pt' WHERE id = ?2").bind(timeZone, u.id).run();
  await h.db
    .prepare("INSERT INTO auth_identities (id, user_id, provider, provider_uid) VALUES (?1, ?2, 'password', ?3)")
    .bind(`ai-${u.id}`, u.id, email)
    .run();
  return u;
}
const env = () => ({ DB: h.db, APP_ENV: "test" }) as unknown as Env;
const sentRows = (userId: string) =>
  h.db
    .prepare("SELECT event_id, occurrence_date FROM agenda_reminders_sent WHERE user_id = ?1")
    .bind(userId)
    .all<{ event_id: string; occurrence_date: string }>();

describe("reminder · o cron manda uma vez e cala a boca", () => {
  it("manda no dia certo e NÃO manda de novo na rodada seguinte", async () => {
    const u = await mailUser("Manda", "manda@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Dentista",
      date: "2026-08-10",
      start_time: "14:30",
      end_time: "15:30",
      remind_days: 2,
    });

    // 8h UTC de 2026-08-08 = dois dias antes → vence agora
    const oito = new Date("2026-08-08T08:00:00Z");
    expect((await runReminders(env(), oito)).sent).toBe(1);
    expect((await sentRows(u.id)).results).toHaveLength(1);
    expect((await sentRows(u.id)).results[0]!.occurrence_date).toBe("2026-08-10");
    expect(
      (await h.db.prepare("SELECT event FROM product_metric_events WHERE user_id = ?1").bind(u.id).all()).results,
    ).toEqual([{ event: "reminder_delivery" }]);

    // rodar de novo na mesma hora não repete (a PK segura)
    expect((await runReminders(env(), oito)).sent).toBe(0);
    // nem uma hora depois, nem no dia seguinte
    expect((await runReminders(env(), new Date("2026-08-08T09:00:00Z"))).sent).toBe(0);
    expect((await runReminders(env(), new Date("2026-08-09T08:00:00Z"))).sent).toBe(0);
    expect((await sentRows(u.id)).results).toHaveLength(1);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) n FROM product_metric_events WHERE user_id = ?1")
        .bind(u.id)
        .first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it("fora das 8h locais, ninguém é acordado", async () => {
    const u = await mailUser("Fuso", "fuso@exemplo.com", "Asia/Tokyo");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Reunião",
      date: "2026-08-10",
      remind_days: 0,
    });
    // 8h UTC = 17h em Tóquio: não é a hora dela
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
    // 23h UTC do dia 9 = 8h do dia 10 em Tóquio: agora sim
    expect((await runReminders(env(), new Date("2026-08-09T23:00:00Z"))).sent).toBe(1);
  });

  // A prova no nível do CRON do que o teste de `localNow` prova na unidade: conta sem fuso
  // confiável não recebe nada, em NENHUMA hora do dia. Antes, essas contas eram tratadas como
  // UTC — quem estava no Brasil recebia o "bom dia" às 5h da manhã. A varredura é por hora, então
  // o teste roda as 24 pra garantir que não existe uma janela em que o e-mail escapa.
  it("conta sem fuso não recebe lembrete em hora nenhuma (e o cron diz por quê)", async () => {
    const u = await h.createUser("Sem fuso", { timeZone: null });
    await h.db.prepare("UPDATE users SET locale = 'pt' WHERE id = ?1").bind(u.id).run();
    await h.db
      .prepare("INSERT INTO auth_identities (id, user_id, provider, provider_uid) VALUES (?1, ?2, 'password', ?3)")
      .bind(`ai-${u.id}`, u.id, "semfuso@exemplo.com")
      .run();
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Consulta",
      date: "2026-08-10",
      remind_days: 0,
    });

    for (let hora = 0; hora < 24; hora++) {
      const run = await runReminders(env(), new Date(`2026-08-10T${String(hora).padStart(2, "0")}:00:00Z`));
      expect(run.sent).toBe(0);
      expect(run.skipped.missingZone).toBe(1);
    }
    // e nada foi marcado como enviado: silêncio de verdade, não e-mail engolido
    expect((await sentRows(u.id)).results).toHaveLength(0);
  });

  it("fuso salvo corrompido conta separado de fuso ausente", async () => {
    const u = await mailUser("Torto", "torto@exemplo.com", "Nao/Existe");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Consulta",
      date: "2026-08-10",
      remind_days: 0,
    });
    const run = await runReminders(env(), new Date("2026-08-10T08:00:00Z"));
    expect(run.sent).toBe(0);
    // Cair em `invalidZone` (e não em `missingZone`) É a separação sendo provada: fuso salvo
    // porém corrompido é dado estragado, não lacuna de cadastro, e merece diagnóstico próprio.
    // `missingZone` não é afirmado aqui porque o harness é compartilhado no arquivo — a conta
    // sem fuso do teste anterior segue no banco e continua entrando na varredura.
    expect(run.skipped.invalidZone).toBe(1);
  });

  it("evento SEM lembrete nunca gera e-mail", async () => {
    const u = await mailUser("Quieto", "quieto@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Sem aviso",
      date: "2026-08-10",
    });
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
  });

  it("série recorrente avisa CADA ocorrência uma vez, sem materializar linha nenhuma (§7)", async () => {
    const u = await mailUser("Semanal", "semanal@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Terapia",
      date: "2026-08-03",
      start_time: "09:00",
      end_time: "10:00",
      remind_days: 0,
      recurrence: { freq: "weekly", interval: 1, byDays: [1] }, // toda segunda
    });
    // a agenda continua com UMA linha, não com N
    const linhas = await h.db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
      .bind(u.id)
      .first<{ n: number }>();
    expect(linhas!.n).toBe(1);

    expect((await runReminders(env(), new Date("2026-08-03T08:00:00Z"))).sent).toBe(1);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(1);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0); // idempotente
    const rows = (await sentRows(u.id)).results.map((r) => r.occurrence_date).sort();
    expect(rows).toEqual(["2026-08-03", "2026-08-10"]);
  });

  it("ocorrência cancelada (exceção) não avisa", async () => {
    const u = await mailUser("Cancelou", "cancelou@exemplo.com", "UTC");
    const src = await calendarSource(u);
    const ev = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Aula",
      date: "2026-08-03",
      start_time: "09:00",
      end_time: "10:00",
      remind_days: 0,
      recurrence: { freq: "weekly", interval: 1, byDays: [1] },
    });
    const seriesId = ev.json.event.series_id as string;
    const ex = await h.request(u.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-08-10",
      action: "cancel",
    });
    expect(ex.status).toBe(200);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
  });

  it("§9: o cron de uma conta não encosta na agenda da outra", async () => {
    const a = await mailUser("Ana", "ana@exemplo.com", "UTC");
    const b = await mailUser("Bruno", "bruno@exemplo.com", "UTC");
    const srcA = await calendarSource(a);
    await h.request(a.token, "POST", "/api/agenda/events", {
      source_id: srcA,
      title: "Só da Ana",
      date: "2026-08-20",
      remind_days: 0,
    });
    expect((await runReminders(env(), new Date("2026-08-20T08:00:00Z"))).sent).toBe(1);
    expect((await sentRows(a.id)).results).toHaveLength(1);
    expect((await sentRows(b.id)).results).toHaveLength(0);
  });
});

describe("reminder · quem recebe e o que não pode calar a rodada", () => {
  const capture = () => {
    const to: string[] = [];
    const withEmail = {
      DB: h.db,
      APP_ENV: "test",
      EMAIL: {
        send: async (message: { to: string }) => {
          to.push(message.to);
          return { messageId: "m" };
        },
      },
    } as unknown as Env;
    return { to, env: withEmail };
  };
  const remindTomorrow = async (u: TestUser, title: string) => {
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title,
      date: "2026-11-11",
      remind_days: 1,
    });
    expect(created.status).toBe(201);
    return created.json.event.id as string;
  };
  const eight = new Date("2026-11-10T08:00:00Z");

  it("conta só Google recebe no e-mail que o Google confirmou, e conta com as duas identidades recebe uma vez", async () => {
    const google = await h.createUser("Só Google");
    await h.db.prepare("UPDATE users SET time_zone = 'UTC' WHERE id = ?1").bind(google.id).run();
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'google', 'sub-only', 'so.google@exemplo.com')",
      )
      .bind(`g-${google.id}`, google.id)
      .run();
    const both = await mailUser("Duas identidades", "senha@exemplo.com", "UTC");
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'google', 'sub-both', 'outro@exemplo.com')",
      )
      .bind(`g-${both.id}`, both.id)
      .run();
    await remindTomorrow(google, "Consulta");
    await remindTomorrow(both, "Reunião");
    const { to, env: withEmail } = capture();
    await runReminders(withEmail, eight);
    expect(to.filter((address) => address === "so.google@exemplo.com")).toHaveLength(1);
    expect(to.filter((address) => address === "senha@exemplo.com" || address === "outro@exemplo.com")).toEqual([
      "senha@exemplo.com",
    ]);
  });

  it("dado corrompido de uma pessoa não impede o aviso das outras", async () => {
    const broken = await mailUser("Dado ruim", "ruim@exemplo.com", "UTC");
    const fine = await mailUser("Tudo certo", "certo@exemplo.com", "UTC");
    const brokenEvent = await remindTomorrow(broken, "Quebrado");
    await remindTomorrow(fine, "Inteiro");
    await h.db
      .prepare("UPDATE agenda_events SET recurrence_json = '{corrompido' WHERE id = ?1")
      .bind(brokenEvent)
      .run();
    const { to, env: withEmail } = capture();
    const run = await runReminders(withEmail, new Date("2026-11-10T08:00:00Z"));
    expect(to).toContain("certo@exemplo.com");
    expect(run.failed).toBe(1);
  });
});
