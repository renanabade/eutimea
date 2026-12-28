// worker/lib/email.ts — envio transacional pelo binding do Cloudflare Email Service.
//
// Sem SDK ou chave externa: o Worker usa o binding EMAIL.
// Sem binding EMAIL (dev local), o e-mail vira console.log e a chamada "dá certo":
// o fluxo de reset continua testável de ponta a ponta copiando o link do terminal.
// i18n: não há i18next no worker — os textos moram num dicionário simples por locale
// aqui embaixo (pt/en/es), mesmo tom calmo, sem urgência fabricada, sem coach. O locale
// vem da tabela users (u.locale) no call site; desconhecido/ausente → pt (base).

import type { Env } from "../env";
import { AUTH_CODE_TTL_MINUTES } from "../../shared/authCodes";

// Os idiomas da casa. Mantém paridade com o front (src/i18n · APP_LOCALES).
export type EmailLocale = "pt" | "en" | "es" | "fr" | "it" | "de";
const EMAIL_LOCALES: readonly EmailLocale[] = ["pt", "en", "es", "fr", "it", "de"];

/**
 * Normaliza o locale da conta. Idioma que não temos (ou ausente) cai em INGLÊS.
 *
 * Antes caía em português, o que deixava o worker fora de passo com o front, que já usa
 * `fallbackLng: "en"` (src/i18n/index.ts). Quem chega de um idioma que não falamos tem mais
 * chance de ler inglês do que português, e a decisão é do autor (2026-08-05): idioma
 * indisponível joga pro inglês, em todo lugar.
 */
function normLocale(locale?: string | null): EmailLocale {
  return EMAIL_LOCALES.includes(locale as EmailLocale) ? (locale as EmailLocale) : "en";
}

/** Assunto + corpo já resolvidos num locale — a forma que o sendEmail consome (menos o `to`). */
export interface LocalizedEmail {
  subject: string;
  text: string;
}

export function existingAccountEmail(locale?: string | null, appUrl = "https://eutimea.com"): LocalizedEmail {
  const copy: Record<EmailLocale, [string, string]> = {
    pt: [
      "Sua conta no eutimea",
      "Este e-mail já tem uma conta. Entre com sua senha ou use ‘Esqueci a senha’. Se não pediu este e-mail, pode ignorá-lo.",
    ],
    en: [
      "Your eutimea account",
      "This email already has an account. Sign in or use ‘Forgot password’. If you did not request this email, you can ignore it.",
    ],
    es: [
      "Tu cuenta de eutimea",
      "Este correo ya tiene una cuenta. Inicia sesión o usa ‘Olvidé mi contraseña’. Si no solicitaste este correo, puedes ignorarlo.",
    ],
    fr: [
      "Votre compte eutimea",
      "Ce courriel possède déjà un compte. Connectez-vous ou utilisez ‘Mot de passe oublié’. Si vous n’avez pas demandé ce message, ignorez-le.",
    ],
    it: [
      "Il tuo account eutimea",
      "Questa email ha già un account. Accedi o usa ‘Password dimenticata’. Se non hai richiesto questa email, puoi ignorarla.",
    ],
    de: [
      "Dein eutimea-Konto",
      "Diese E-Mail hat bereits ein Konto. Melde dich an oder nutze ‘Passwort vergessen’. Falls du diese E-Mail nicht angefordert hast, kannst du sie ignorieren.",
    ],
  };
  const [subject, text] = copy[normLocale(locale)];
  return { subject, text: `${text}\n\n${appUrl.replace(/\/$/, "")}/login` };
}

interface SendArgs {
  to: string;
  subject: string;
  text: string;
  /** Remetente fixo (e-mails de marketing saem sempre de no-reply@eutimea.com). */
  from?: string;
  replyTo?: string;
  /** Cabeçalhos extras (ex.: List-Unsubscribe). */
  headers?: Record<string, string>;
}

/** Envia (ou loga, em dev). Nunca lança: falha de e-mail não pode derrubar a rota que
 * chamou — quem chama decide o que fazer com o `false` (em geral, nada: anti-enumeração). */
export async function sendEmail(env: Env, { to, subject, text, from, replyTo, headers }: SendArgs): Promise<boolean> {
  if (!env.EMAIL) {
    if (env.APP_ENV !== "development" && env.APP_ENV !== "test") {
      console.error("email_not_configured");
      return false;
    }
    console.log(`[email dev] para: ${to} | assunto: ${subject}\n${text}`);
    return true;
  }

  try {
    const receipt = await env.EMAIL.send({
      from: { email: from ?? env.EMAIL_FROM_ADDRESS ?? "no-reply@eutimea.com", name: "eutimea" },
      to,
      subject,
      text,
      ...(replyTo ? { replyTo } : {}),
      ...(headers ? { headers } : {}),
    });
    if (!receipt?.messageId) {
      console.error("email_send_no_receipt");
      return false;
    }
    return true;
  } catch {
    // Erros do provedor podem conter destinatário ou conteúdo; registre só o evento.
    console.error("email_send_error");
    return false;
  }
}

// Um template por texto: assunto fixo + corpo que interpola só o link (dado nosso, não do
// usuário — nada de conteúdo de usuário em posição de HTML/código; e-mail segue sendo text puro).
interface EmailTemplate {
  subject: string;
  body: (link: string) => string[];
}

/** Redefinição de senha — calmo, direto, sem urgência fabricada. Link vale 30 min. */
const RESET: Record<EmailLocale, EmailTemplate> = {
  pt: {
    subject: "Redefinir sua senha — eutimea",
    body: (link) => [
      "Olá,",
      "",
      "Alguém (provavelmente você) pediu para redefinir a senha da sua conta no eutimea.",
      "Se foi você, é só abrir o link abaixo — ele vale por 30 minutos:",
      "",
      link,
      "",
      "Se não foi você, pode ignorar este e-mail com tranquilidade: nada muda na sua conta.",
      "",
      "— eutimea",
    ],
  },
  en: {
    subject: "Reset your password — eutimea",
    body: (link) => [
      "Hi,",
      "",
      "Someone (probably you) asked to reset the password for your eutimea account.",
      "If it was you, just open the link below — it's good for 30 minutes:",
      "",
      link,
      "",
      "If it wasn't you, you can safely ignore this email: nothing changes in your account.",
      "",
      "— eutimea",
    ],
  },
  es: {
    subject: "Restablecer tu contraseña — eutimea",
    body: (link) => [
      "Hola,",
      "",
      "Alguien (probablemente tú) pidió restablecer la contraseña de tu cuenta en eutimea.",
      "Si fuiste tú, solo abre el enlace de abajo — vale por 30 minutos:",
      "",
      link,
      "",
      "Si no fuiste tú, puedes ignorar este correo con tranquilidad: nada cambia en tu cuenta.",
      "",
      "— eutimea",
    ],
  },
  fr: {
    subject: "Réinitialiser ton mot de passe — eutimea",
    body: (link) => [
      "Salut,",
      "",
      "Quelqu'un (probablement toi) a demandé à réinitialiser le mot de passe de ton compte eutimea.",
      "Si c'était toi, ouvre simplement le lien ci-dessous — il est valable 30 minutes :",
      "",
      link,
      "",
      "Si ce n'était pas toi, tu peux ignorer cet e-mail en toute tranquillité : rien ne change dans ton compte.",
      "",
      "— eutimea",
    ],
  },
  it: {
    subject: "Reimposta la tua password — eutimea",
    body: (link) => [
      "Ciao,",
      "",
      "Qualcuno (probabilmente tu) ha chiesto di reimpostare la password del tuo account eutimea.",
      "Se sei stato tu, apri il link qui sotto — è valido per 30 minuti:",
      "",
      link,
      "",
      "Se non sei stato tu, puoi ignorare questa email con tranquillità: nulla cambia nel tuo account.",
      "",
      "— eutimea",
    ],
  },
  de: {
    subject: "Passwort zurücksetzen — eutimea",
    body: (link) => [
      "Hallo,",
      "",
      "Jemand (wahrscheinlich du) hat angefragt, das Passwort deines eutimea-Kontos zurückzusetzen.",
      "Wenn du es warst, öffne einfach den Link unten — er ist 30 Minuten gültig:",
      "",
      link,
      "",
      "Wenn du es nicht warst, kannst du diese E-Mail beruhigt ignorieren: An deinem Konto ändert sich nichts.",
      "",
      "— eutimea",
    ],
  },
};

/** Confirmação de endereço — sem urgência; a conta já funciona sem isto. Link vale 24 h. */
const VERIFY: Record<EmailLocale, EmailTemplate> = {
  pt: {
    subject: "Confirme seu e-mail — eutimea",
    body: (link) => [
      "Olá,",
      "",
      "Bem-vindo ao eutimea. Para confirmar que este e-mail é seu, abra o link abaixo —",
      "ele vale por 24 horas:",
      "",
      link,
      "",
      "Sem pressa: sua conta já funciona. Confirmar só ajuda a manter o acesso seguro.",
      "Se não foi você quem criou a conta, pode ignorar este e-mail.",
      "",
      "— eutimea",
    ],
  },
  en: {
    subject: "Confirm your email — eutimea",
    body: (link) => [
      "Hi,",
      "",
      "Welcome to eutimea. To confirm this email is yours, open the link below —",
      "it's good for 24 hours:",
      "",
      link,
      "",
      "No rush: your account already works. Confirming just helps keep your access secure.",
      "If you didn't create this account, you can ignore this email.",
      "",
      "— eutimea",
    ],
  },
  es: {
    subject: "Confirma tu correo — eutimea",
    body: (link) => [
      "Hola,",
      "",
      "Bienvenido a eutimea. Para confirmar que este correo es tuyo, abre el enlace de abajo —",
      "vale por 24 horas:",
      "",
      link,
      "",
      "Sin prisa: tu cuenta ya funciona. Confirmar solo ayuda a mantener tu acceso seguro.",
      "Si no fuiste tú quien creó la cuenta, puedes ignorar este correo.",
      "",
      "— eutimea",
    ],
  },
  fr: {
    subject: "Confirme ton e-mail — eutimea",
    body: (link) => [
      "Salut,",
      "",
      "Bienvenue sur eutimea. Pour confirmer que cet e-mail est bien le tien, ouvre le lien ci-dessous —",
      "il est valable 24 heures :",
      "",
      link,
      "",
      "Pas de précipitation : ton compte fonctionne déjà. La confirmation aide simplement à garder ton accès en sécurité.",
      "Si tu n'es pas à l'origine de ce compte, tu peux ignorer cet e-mail.",
      "",
      "— eutimea",
    ],
  },
  it: {
    subject: "Conferma la tua email — eutimea",
    body: (link) => [
      "Ciao,",
      "",
      "Benvenuto su eutimea. Per confermare che questa email è tua, apri il link qui sotto —",
      "è valido per 24 ore:",
      "",
      link,
      "",
      "Senza fretta: il tuo account funziona già. Confermare aiuta solo a mantenere sicuro il tuo accesso.",
      "Se non sei stato tu a creare l'account, puoi ignorare questa email.",
      "",
      "— eutimea",
    ],
  },
  de: {
    subject: "Bestätige deine E-Mail — eutimea",
    body: (link) => [
      "Hallo,",
      "",
      "Willkommen bei eutimea. Um zu bestätigen, dass diese E-Mail dir gehört, öffne den Link unten —",
      "er ist 24 Stunden gültig:",
      "",
      link,
      "",
      "Kein Stress: Dein Konto funktioniert bereits. Die Bestätigung hilft nur, deinen Zugang sicher zu halten.",
      "Falls du dieses Konto nicht erstellt hast, kannst du diese E-Mail ignorieren.",
      "",
      "— eutimea",
    ],
  },
};

// ---------------------------------------------------------------------------
// LEMBRETE DE EVENTO — o único e-mail que carrega CONTEÚDO do usuário.
//
// CONTRACTS §8: o título vai VERBATIM, nunca traduzido, nunca reformulado. Só a moldura (o
// assunto e a linha de contexto) fala o idioma da conta. E-mail é texto puro, então o título não
// tem posição de HTML/código — o mesmo cuidado dos templates acima.
//
// Tom: informa e sai. Sem "não perca", sem contagem regressiva, sem cobrança pelo que ficou pra
// trás. A pessoa pediu para ser avisada uma vez; o e-mail faz isso e cala a boca.
// ---------------------------------------------------------------------------

export interface ReminderContext {
  title: string; // dado do usuário — verbatim (§8)
  date: string; // 'YYYY-MM-DD' da ocorrência
  time: string | null; // 'HH:MM' ou null (dia inteiro / sem hora)
  daysAhead: 0 | 1 | 2;
}

interface ReminderStrings {
  subject: (title: string) => string;
  /** a linha que situa no tempo: hoje / amanhã / em dois dias */
  when: [today: string, tomorrow: string, inTwoDays: string];
  at: (time: string) => string; // "às 14:30"
  allDay: string;
  closing: string;
}

const REMINDER: Record<EmailLocale, ReminderStrings> = {
  pt: {
    subject: (title) => `Lembrete: ${title}`,
    when: ["É hoje.", "É amanhã.", "É depois de amanhã."],
    at: (time) => `às ${time}`,
    allDay: "o dia inteiro",
    closing: "Você pediu este lembrete ao marcar o evento. Dá para tirar a qualquer momento, no próprio evento.",
  },
  en: {
    subject: (title) => `Reminder: ${title}`,
    when: ["It's today.", "It's tomorrow.", "It's the day after tomorrow."],
    at: (time) => `at ${time}`,
    allDay: "all day",
    closing: "You asked for this reminder when you set the event. You can remove it any time, on the event itself.",
  },
  es: {
    subject: (title) => `Recordatorio: ${title}`,
    when: ["Es hoy.", "Es mañana.", "Es pasado mañana."],
    at: (time) => `a las ${time}`,
    allDay: "todo el día",
    closing: "Pediste este recordatorio al marcar el evento. Puedes quitarlo cuando quieras, en el propio evento.",
  },
  fr: {
    subject: (title) => `Rappel : ${title}`,
    when: ["C'est aujourd'hui.", "C'est demain.", "C'est après-demain."],
    at: (time) => `à ${time}`,
    allDay: "toute la journée",
    closing:
      "Tu as demandé ce rappel en créant l'événement. Tu peux l'enlever quand tu veux, sur l'événement lui-même.",
  },
  it: {
    subject: (title) => `Promemoria: ${title}`,
    when: ["È oggi.", "È domani.", "È dopodomani."],
    at: (time) => `alle ${time}`,
    allDay: "tutto il giorno",
    closing:
      "Hai chiesto questo promemoria quando hai impostato l'evento. Puoi toglierlo quando vuoi, sull'evento stesso.",
  },
  de: {
    subject: (title) => `Erinnerung: ${title}`,
    when: ["Es ist heute.", "Es ist morgen.", "Es ist übermorgen."],
    at: (time) => `um ${time}`,
    allDay: "den ganzen Tag",
    closing:
      "Du hast diese Erinnerung beim Anlegen des Termins gewünscht. Du kannst sie jederzeit am Termin selbst entfernen.",
  },
};

/** Lembrete de um evento no idioma da conta; o TÍTULO nunca é traduzido (§8). */
export function reminderEmail(ctx: ReminderContext, locale?: string | null): LocalizedEmail {
  const s = REMINDER[normLocale(locale)];
  const clock = ctx.time ? s.at(ctx.time) : s.allDay;
  return {
    subject: s.subject(ctx.title),
    text: [ctx.title, "", `${s.when[ctx.daysAhead]} ${ctx.date}, ${clock}.`, "", s.closing, "", "— eutimea"].join("\n"),
  };
}

function resolve(table: Record<EmailLocale, EmailTemplate>, link: string, locale?: string | null): LocalizedEmail {
  const tpl = table[normLocale(locale)];
  return { subject: tpl.subject, text: tpl.body(link).join("\n") };
}

/** E-mail de redefinição de senha no idioma do usuário (fallback pt). */
export function resetEmail(link: string, locale?: string | null): LocalizedEmail {
  return resolve(RESET, link, locale);
}

/** E-mail de confirmação de endereço no idioma do usuário (fallback pt). */
export function verifyEmail(link: string, locale?: string | null): LocalizedEmail {
  return resolve(VERIFY, link, locale);
}

/** Validade do código, no mesmo valor que o app mostra (shared/authCodes.ts). */
function codeValidity(locale: EmailLocale): string {
  const minutes = AUTH_CODE_TTL_MINUTES;
  const lines: Record<EmailLocale, string> = {
    pt: `O código vale ${minutes} minutos.`,
    en: `The code is valid for ${minutes} minutes.`,
    es: `El código vale ${minutes} minutos.`,
    fr: `Le code est valable ${minutes} minutes.`,
    it: `Il codice vale ${minutes} minuti.`,
    de: `Der Code ist ${minutes} Minuten gültig.`,
  };
  return lines[locale];
}

function codeEmail(
  messages: Record<EmailLocale, { subject: string; lead: string; tail?: string }>,
  code: string,
  locale?: string | null,
): LocalizedEmail {
  const resolved = normLocale(locale);
  const message = messages[resolved];
  const tail = message.tail ? ["", message.tail] : [];
  return {
    subject: message.subject,
    text: [message.lead, "", code, "", codeValidity(resolved), ...tail, "", "— eutimea"].join("\n"),
  };
}

/** Código de entrada do cadastro por senha. Diferente do link de ajustes, este é curto e
 * serve só para provar o endereço ANTES de qualquer sessão ser emitida. */
export function verifySignupEmail(code: string, locale?: string | null): LocalizedEmail {
  return codeEmail(
    {
      pt: {
        subject: "Seu código de acesso — eutimea",
        lead: "Use este código para confirmar seu e-mail e entrar no eutimea:",
      },
      en: { subject: "Your sign-up code — eutimea", lead: "Use this code to confirm your email and enter eutimea:" },
      es: {
        subject: "Tu código de acceso — eutimea",
        lead: "Usa este código para confirmar tu correo y entrar en eutimea:",
      },
      fr: {
        subject: "Ton code d'inscription — eutimea",
        lead: "Utilise ce code pour confirmer ton e-mail et accéder à eutimea :",
      },
      it: {
        subject: "Il tuo codice di accesso — eutimea",
        lead: "Usa questo codice per confermare la tua email e accedere a eutimea:",
      },
      de: {
        subject: "Dein Anmeldecode — eutimea",
        lead: "Nutze diesen Code, um deine E-Mail zu bestätigen und eutimea zu öffnen:",
      },
    },
    code,
    locale,
  );
}

/** Código de desbloqueio depois de várias senhas erradas. Quem não tentou entrar pode ignorar:
 *  a conta segue protegida e a senha não mudou. */
export function unlockEmail(code: string, locale?: string | null): LocalizedEmail {
  return codeEmail(
    {
      pt: {
        subject: "Código para liberar sua entrada — eutimea",
        lead: "Houve várias tentativas de entrar na sua conta com a senha errada, então pausamos a entrada por senha. Use este código para liberar o acesso:",
        tail: "Se não foi você, ignore este e-mail. Sua senha não mudou.",
      },
      en: {
        subject: "Code to unlock your sign-in — eutimea",
        lead: "There were several attempts to sign in to your account with the wrong password, so we paused password sign-in. Use this code to unlock it:",
        tail: "If this wasn't you, ignore this email. Your password has not changed.",
      },
      es: {
        subject: "Código para liberar tu acceso — eutimea",
        lead: "Hubo varios intentos de entrar en tu cuenta con la contraseña equivocada, así que pausamos el acceso con contraseña. Usa este código para liberarlo:",
        tail: "Si no fuiste tú, ignora este correo. Tu contraseña no cambió.",
      },
      fr: {
        subject: "Code pour débloquer ta connexion — eutimea",
        lead: "Il y a eu plusieurs tentatives de connexion à ton compte avec un mauvais mot de passe, alors nous avons suspendu la connexion par mot de passe. Utilise ce code pour la débloquer :",
        tail: "Si ce n'était pas toi, ignore cet e-mail. Ton mot de passe n'a pas changé.",
      },
      it: {
        subject: "Codice per sbloccare l'accesso — eutimea",
        lead: "Ci sono stati diversi tentativi di accedere al tuo account con la password sbagliata, quindi abbiamo sospeso l'accesso con password. Usa questo codice per sbloccarlo:",
        tail: "Se non sei stato tu, ignora questa email. La tua password non è cambiata.",
      },
      de: {
        subject: "Code zum Entsperren deiner Anmeldung — eutimea",
        lead: "Es gab mehrere Anmeldeversuche mit einem falschen Passwort, deshalb haben wir die Anmeldung per Passwort pausiert. Nutze diesen Code, um sie zu entsperren:",
        tail: "Falls du das nicht warst, ignoriere diese E-Mail. Dein Passwort hat sich nicht geändert.",
      },
    },
    code,
    locale,
  );
}

/** Código para redefinir a senha no app (lá dentro substitui o link; a web segue com o link).
 *  Também serve para quem só entrava com Google ou Apple criar uma senha. */
export function resetCodeEmail(code: string, locale?: string | null): LocalizedEmail {
  return codeEmail(
    {
      pt: {
        subject: "Código para redefinir sua senha — eutimea",
        lead: "Use este código no app para criar uma senha nova:",
        tail: "Se não pediu, ignore este e-mail. Sua senha não muda sem o código.",
      },
      en: {
        subject: "Code to reset your password — eutimea",
        lead: "Use this code in the app to create a new password:",
        tail: "If you didn't ask for it, ignore this email. Your password doesn't change without the code.",
      },
      es: {
        subject: "Código para restablecer tu contraseña — eutimea",
        lead: "Usa este código en la app para crear una contraseña nueva:",
        tail: "Si no lo pediste, ignora este correo. Tu contraseña no cambia sin el código.",
      },
      fr: {
        subject: "Code pour réinitialiser ton mot de passe — eutimea",
        lead: "Utilise ce code dans l'app pour créer un nouveau mot de passe :",
        tail: "Si tu ne l'as pas demandé, ignore cet e-mail. Ton mot de passe ne change pas sans le code.",
      },
      it: {
        subject: "Codice per reimpostare la password — eutimea",
        lead: "Usa questo codice nell'app per creare una nuova password:",
        tail: "Se non l'hai chiesto, ignora questa email. La tua password non cambia senza il codice.",
      },
      de: {
        subject: "Code zum Zurücksetzen deines Passworts — eutimea",
        lead: "Nutze diesen Code in der App, um ein neues Passwort festzulegen:",
        tail: "Falls du das nicht angefordert hast, ignoriere diese E-Mail. Ohne den Code ändert sich dein Passwort nicht.",
      },
    },
    code,
    locale,
  );
}

/** Resposta enviada manualmente pelo suporte a partir do painel /mod (em texto simples, sem vazamento entre contas). */
export function supportTicketReplyEmail(
  locale: string | null | undefined,
  {
    protocol,
    subject,
    reply,
    appUrl = "https://eutimea.com",
    isPublic = false,
  }: { protocol: string; subject: string; reply: string; appUrl?: string; isPublic?: boolean },
): LocalizedEmail {
  const base = appUrl.replace(/\/$/, "");
  const link = isPublic ? `${base}/support` : `${base}/settings#settings-help`;
  const copy: Record<EmailLocale, { title: string; intro: string; follow: string }> = {
    pt: {
      title: `Chamado ${protocol} — eutimea`,
      intro: `Respondemos ao seu chamado ${protocol} (${subject}):`,
      follow: "Você pode responder por este e-mail ou acompanhar no app:",
    },
    en: {
      title: `Ticket ${protocol} — eutimea`,
      intro: `We replied to your support ticket ${protocol} (${subject}):`,
      follow: "You can reply to this email or follow up in the app:",
    },
    es: {
      title: `Ticket ${protocol} — eutimea`,
      intro: `Respondemos a tu consulta ${protocol} (${subject}):`,
      follow: "Puedes responder a este correo o seguir la conversación en la app:",
    },
    fr: {
      title: `Demande ${protocol} — eutimea`,
      intro: `Nous avons répondu à ta demande ${protocol} (${subject}) :`,
      follow: "Tu peux répondre à cet e-mail ou suivre l'échange dans l'app :",
    },
    it: {
      title: `Richiesta ${protocol} — eutimea`,
      intro: `Abbiamo risposto alla tua richiesta ${protocol} (${subject}):`,
      follow: "Puoi rispondere a questa email o continuare nell'app:",
    },
    de: {
      title: `Anfrage ${protocol} — eutimea`,
      intro: `Wir haben auf deine Anfrage ${protocol} (${subject}) geantwortet:`,
      follow: "Du kannst direkt auf diese E-Mail antworten oder den Verlauf in der App verfolgen:",
    },
  };
  const c = copy[normLocale(locale)];
  return {
    subject: c.title,
    text: [c.intro, "", reply, "", c.follow, link, "", "— eutimea"].join("\n"),
  };
}
