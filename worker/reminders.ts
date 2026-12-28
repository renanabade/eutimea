// worker/reminders.ts — o cron que manda o lembrete de evento por e-mail.
//
// Roda de hora em hora (wrangler.toml · [triggers]) e, pra cada conta, só age quando SÃO ~8h NO
// FUSO DELA. É assim porque a Agenda é TEMPO DE PAREDE LOCAL (CONTRACTS §7): "o dia do evento"
// só existe em relação ao `users.time_zone`, e um disparo em UTC mandaria o aviso de manhã pra
// uns e de madrugada pra outros.
//
// O que este arquivo NÃO faz, de propósito:
//   • não materializa ocorrência nenhuma (CONTRACTS §7) — expande a série em memória, igual às
//     rotas de leitura;
//   • não insiste. UM lembrete por (evento, ocorrência), garantido pela PK de
//     agenda_reminders_sent. Rodar duas vezes na mesma hora não manda dois e-mails;
//   • não avisa o que já passou: ocorrência anterior a hoje nunca vira e-mail atrasado.
//
// Cifra: o título é Classe C e vive cifrado (docs/ENCRYPTION.md, regime 'server'). O cron
// consegue decifrar porque a KEK é do Worker — foi essa escolha (não-E2E, consciente) que tornou
// este lembrete possível. Com E2E, ninguém além do navegador da pessoa poderia montar o e-mail.

import type { Env } from "./env";
import { exceptionMovedTo, expandSeries, type Recurrence, type RecurrenceException } from "../shared/recurrence";

const parsePayload = (json: string | null): unknown => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};
import { dueOccurrences, parseRemindDays, reminderWindow } from "../shared/reminder";
import { getOrCreateDek, decryptField } from "./lib/contentCrypto";
import { sendEmail, reminderEmail } from "./lib/email";
import { recordProductMetric } from "./lib/productMetrics";

/** Hora local (no fuso da conta) em que o lembrete sai. De manhã, uma vez. */
const SEND_HOUR = 8;

interface EventRow {
  id: string;
  user_id: string;
  title: string;
  date: string;
  start_time: string | null;
  all_day: number;
  recurrence_json: string | null;
  remind_days: number | null;
  title_enc: string | null;
  enc: number;
}

/**
 * Que horas são AGORA no fuso de uma conta, e que dia é lá.
 * Usa Intl (existe no workerd) em vez de conta de offset: pega horário de verão de graça.
 *
 * Sem fuso confiável, devolve `null` — e quem chama NÃO manda o e-mail. O default antigo era
 * UTC, e UTC aqui não é um palpite conservador: é a hora errada disfarçada de fato. Pra uma conta
 * brasileira, "8h UTC" é 5h da manhã. Um lembrete que chega de madrugada é pior que lembrete
 * nenhum, e a RFC 5545 §3.3.5 diz o contrário do que fazíamos — hora sem fuso se lê no fuso do
 * OBSERVADOR, não em UTC. Silêncio > acordar alguém na hora errada.
 */
export function localNow(now: Date, timeZone: string | null): { day: string; hour: number } | null {
  if (!timeZone) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(now);
  } catch {
    return null; // fuso salvo é lixo: é corrupção de dado, não ausência — ver o log em runReminders
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  // "24" aparece em algumas implementações pra meia-noite com hour12:false
  const hour = Number(get("hour")) % 24;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour };
}

/**
 * Uma rodada do cron. Devolve quantos e-mails saíram — usado pelo teste e pelo log.
 *
 * `now` é injetável pra o teste poder ser determinístico sem esperar as 8 da manhã.
 */
export async function runReminders(
  env: Env,
  now = new Date(),
): Promise<{ sent: number; failed: number; skipped: { missingZone: number; invalidZone: number } }> {
  // Só as contas que TÊM lembrete configurado entram na conta. O índice parcial da 0030 faz
  // essa varredura ler só as linhas que pediram — não a agenda inteira da base.
  // O endereço não mora em `users`: vem da identidade de senha (provider_uid) ou, em conta só
  // Google, do e-mail que o Google confirmou. Uma linha por pessoa, mesmo com as duas identidades,
  // para nunca mandar o mesmo aviso duas vezes.
  //
  // E-MAIL CONFIRMADO É OBRIGATÓRIO AQUI, e não é sobre custo de servidor: sem essa cláusula,
  // qualquer um cadastra o endereço de OUTRA pessoa, nunca confirma, cria um evento com lembrete
  // — e o eutimea passa a mandar mensagem toda manhã, do nosso domínio remetente, pra um estranho
  // que nunca pediu nada. Isso queima reputação de envio (o domínio vira spam pra todo mundo) e
  // é comunicação a titular sem base legal. O cron é o único lugar do produto que escreve pra
  // fora por iniciativa própria; ele só fala com quem provou ser dono da caixa.
  const users = (
    await env.DB.prepare(
      `SELECT u.id, u.locale, u.time_zone, COALESCE(
         (SELECT ai.provider_uid FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 'password' LIMIT 1),
         (SELECT ai.email FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider IN ('google', 'apple') AND ai.email IS NOT NULL LIMIT 1)
       ) AS email
       FROM users u
      WHERE u.email_verified_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM agenda_events e WHERE e.user_id = u.id AND e.remind_days IS NOT NULL)`,
    ).all<{ id: string; email: string | null; locale: string | null; time_zone: string | null }>()
  ).results;

  let sent = 0;
  // Contas puladas por não ter fuso confiável. A contagem é AGREGADA e sem id de ninguém: serve
  // pra responder "por que não saiu e-mail nenhum hoje?" sem virar rastro de usuário (Nível A).
  // Ausente e inválido contam separado de propósito — o segundo é dado corrompido, não lacuna.
  let missingZone = 0;
  let invalidZone = 0;
  // Uma conta com dado ruim (recorrência corrompida, cifra indisponível) não pode calar as outras.
  // A falha é contada sem id, como os pulos acima.
  let failed = 0;
  for (const user of users) {
    try {
      sent += await remindUser(
        env,
        now,
        user,
        () => missingZone++,
        () => invalidZone++,
      );
    } catch {
      failed++;
    }
  }
  if (failed) console.error("reminders_user_failed", { failed });

  if (missingZone || invalidZone) {
    // `console` é o que o cron tem: o retorno é descartado por quem chama (worker/index.ts).
    console.warn("reminders_skipped_no_time_zone", { missingZone, invalidZone });
  }
  return { sent, failed, skipped: { missingZone, invalidZone } };
}

/** Os lembretes de UMA pessoa nesta rodada. Devolve quantos e-mails saíram. */
async function remindUser(
  env: Env,
  now: Date,
  user: { id: string; email: string | null; locale: string | null; time_zone: string | null },
  onMissingZone: () => void,
  onInvalidZone: () => void,
): Promise<number> {
  let sent = 0;
  if (!user.email) return 0; // conta sem endereço não tem pra onde mandar
  const local = localNow(now, user.time_zone);
  if (!local) {
    // Sem fuso confiável não existe "8h dela" — e inventar uma é o bug que este conserto mata.
    if (user.time_zone) onInvalidZone();
    else onMissingZone();
    return 0;
  }
  const { day: today, hour } = local;
  if (hour !== SEND_HOUR) return 0; // ainda não é a hora DELA

  const { from, to } = reminderWindow(today);

  // CONTRACTS §9: todo query escopado por user_id, inclusive aqui dentro do cron.
  const events = (
    await env.DB.prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND remind_days IS NOT NULL")
      .bind(user.id)
      .all<EventRow>()
  ).results;
  if (events.length === 0) return 0;

  const exceptions = (
    await env.DB.prepare(
      `SELECT series_id, original_date, action, payload_json FROM agenda_exceptions
      WHERE user_id = ?1 AND original_date BETWEEN ?2 AND ?3`,
    )
      .bind(user.id, from, to)
      .all<{ series_id: string; original_date: string; action: string; payload_json: string | null }>()
  ).results;

  // já avisados nesta janela — uma leitura só, em vez de um SELECT por ocorrência
  const already = new Set(
    (
      await env.DB.prepare(
        `SELECT event_id, occurrence_date FROM agenda_reminders_sent
        WHERE user_id = ?1 AND occurrence_date BETWEEN ?2 AND ?3`,
      )
        .bind(user.id, from, to)
        .all<{ event_id: string; occurrence_date: string }>()
    ).results.map((r) => `${r.event_id}|${r.occurrence_date}`),
  );

  let dek: CryptoKey | null = null;
  for (const ev of events) {
    const remindDays = parseRemindDays(ev.remind_days);
    if (remindDays === null) continue;

    const rule = ev.recurrence_json ? (JSON.parse(ev.recurrence_json) as Recurrence) : null;
    const evExceptions: RecurrenceException[] = exceptions
      .filter((x) => x.series_id === ev.id)
      .map((x) => ({
        original_date: x.original_date,
        action: x.action === "modify" ? "modify" : "cancel",
        moved_to: x.action === "modify" ? exceptionMovedTo(parsePayload(x.payload_json)) : null,
      }));
    const occurrences = expandSeries(ev.date, rule, from, to, evExceptions).map((o) => o.date);
    const due = dueOccurrences(today, { occurrences, remindDays }).filter((occ) => !already.has(`${ev.id}|${occ}`));
    if (due.length === 0) continue;

    // a DEK só é pedida quando há e-mail pra mandar (cache por isolate em contentCrypto.ts)
    if (dek === null) dek = await getOrCreateDek(env.DB, env, user.id);
    let title = ev.title;
    if (ev.enc === 1 && ev.title_enc && dek) {
      title = await decryptField(ev.title_enc, dek, "agenda_events", ev.id, "title");
    }

    for (const occ of due) {
      // MARCA ANTES DE MANDAR. Se o e-mail falhar, a pessoa fica sem o aviso daquele dia — o
      // contrário (mandar, falhar ao gravar, e o próximo cron mandar de novo) é um app que
      // repete o mesmo aviso, que é justamente o que não queremos ser. Silêncio > insistência.
      const claim = await env.DB.prepare(
        `INSERT OR IGNORE INTO agenda_reminders_sent (event_id, user_id, occurrence_date)
         VALUES (?1, ?2, ?3)`,
      )
        .bind(ev.id, user.id, occ)
        .run();
      if (!claim.meta.changes) continue; // outra rodada pegou primeiro

      const mail = reminderEmail(
        { title, date: occ, time: ev.all_day === 1 ? null : ev.start_time, daysAhead: remindDays },
        user.locale,
      );
      await sendEmail(env, { to: user.email, subject: mail.subject, text: mail.text });
      await recordProductMetric(env.DB, user.id, "reminder_delivery", `${ev.id}:${occ}`).catch(() => {});
      sent++;
    }
  }
  return sent;
}
