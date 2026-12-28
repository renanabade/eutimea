// worker/founder/emails.ts: the emails of the three waves of the Founder Batch, with the approved text. Literal
// text: changing a comma here changes the copy. `{LINK}` becomes the unsubscribe link.

export type FounderWave = 1 | 2 | 3;
export type FounderLang = "pt" | "en";

const WAVES: Record<FounderLang, Record<FounderWave, { subject: string; body: string }>> = {
  pt: {
    1: {
      subject: "eutimea 2027 + lote vitalício de dezembro",
      body: `Oi, aqui é a equipe do eutimea.

Se você abriu o app nos últimos dias, deve ter notado que ele ficou mais enxuto. Tirei os módulos extras que só adicionavam peso para focar no que realmente funciona todo dia: hábitos, tarefas, calendário e consistência.

O plano gratuito continua cobrindo quase toda a rotina diária. Mas, para fechar o ano e financiar a evolução do app em 2027, abri um Lote Fundador Vitalício por R$ 79,00 (pagamento único) — menos que o valor de 1 ano de assinatura (R$ 129,90).

Ele libera estatísticas completas, temas extras, até 5 congelamentos e futuras melhorias do plano Premium na Web, Android e iOS, sem mensalidade. (Só não inclui eventuais módulos extras de IA cobrados por uso, caso existam no futuro.)

O lote vai até 31/12 às 23h59 ou até fechar 50 vagas. Dá pra pagar no Pix ou cartão, com garantia de 7 dias:
https://eutimea.com/fundador

Valeu por usar o app. Se tiver qualquer feedback sobre a nova versão, pode responder este e-mail que eu mesmo leio.

Abraço,
Equipe eutimea

Não quer mais receber novidades do eutimea? Clique aqui para se descadastrar: {LINK}`,
    },
    2: {
      subject: "Faltam 9 dias para fechar o lote vitalício do eutimea",
      body: `Oi, aqui é a equipe do eutimea.

Passando rápido para avisar que o Lote Fundador Vitalício do eutimea (R$ 79, pagamento único) entra na reta final — encerra dia 31/12 às 23h59.

Se você está planejando organizar os hábitos e a rotina para 2027 e quer travar o acesso Premium para sempre (Web, Android e iOS) sem pagar mensalidade, o link segue no ar:
https://eutimea.com/fundador

Ativação em até 24h e garantia incondicional de 7 dias.

Bom fim de ano por aí,
Equipe eutimea

Para não receber mais estes e-mails: Descadastrar: {LINK}`,
    },
    3: {
      subject: "Últimas 48h: eutimea Vitalício encerra amanhã",
      body: `Oi,

Último aviso: o Lote Fundador Vitalício do eutimea (R$ 79, pagamento único) fecha amanhã, 31/12 às 23h59. Depois disso, o Premium volta a ser só por assinatura.

Se fizer sentido pra você começar 2027 com o acesso travado:
https://eutimea.com/fundador

Bom 2027,
Equipe eutimea

Para não receber mais estes e-mails: Descadastrar: {LINK}`,
    },
  },
  en: {
    1: {
      subject: "eutimea 2027 + December Lifetime batch",
      body: `Hi, this is the team behind eutimea.

If you opened the app recently, you probably noticed it’s much lighter now. I stripped out the extra modules to focus strictly on what actually works every day: habits, tasks, calendar sync, and consistency.

The free plan still covers almost all daily use. To close out 2026 and fund development in 2027, I’m opening a Founder Lifetime batch for $19 (one-time payment) — less than half the annual plan ($44.99/yr).

It unlocks full statistics, extra themes, up to 5 streak freezes, and future improvements to the core Premium plan across Web, iOS, and Android. (Optional pay-per-use AI add-ons, if ever added in the future, are excluded.)

It closes Dec 31 at 11:59 PM (BRT) or at 50 spots, with a 7-day no-questions-asked refund:
https://eutimea.com/founder

Thanks for using eutimea. If you have any feedback on the simplified version, just reply to this email.

Best,
The eutimea team

Don't want these updates? Unsubscribe here: {LINK}`,
    },
    2: {
      subject: "9 days left for eutimea Lifetime ($19)",
      body: `Hi, the eutimea team here.

Quick heads-up: the eutimea Founder Lifetime batch ($19 one-time) closes on Dec 31 at 11:59 PM (BRT).

If you’re setting up your routine for 2027 and want to lock in Premium across Web, iOS, and Android without a recurring subscription:
https://eutimea.com/founder

Activation within 24h and 7-day full refund guarantee.

Best,
The eutimea team

Unsubscribe: Click here: {LINK}`,
    },
    3: {
      subject: "Final 48h: eutimea Lifetime closes tomorrow",
      body: `Hi,

Last reminder: the eutimea Founder Lifetime batch ($19 one-time) closes tomorrow, Dec 31 at 11:59 PM (BRT). After that, Premium returns to subscription-only.

If you want to lock it in before 2027:
https://eutimea.com/founder

Wishing you a great 2027,
The eutimea team

Unsubscribe: Click here: {LINK}`,
    },
  },
};

export function founderWaveEmail(
  wave: FounderWave,
  lang: FounderLang,
  link: string,
): { subject: string; text: string } {
  const tpl = WAVES[lang][wave];
  return { subject: tpl.subject, text: tpl.body.replace("{LINK}", link) };
}

/** users.locale pt* → Portuguese; everything else → English. */
export function founderLang(locale: string | null | undefined): FounderLang {
  return (locale ?? "").toLowerCase().startsWith("pt") ? "pt" : "en";
}
