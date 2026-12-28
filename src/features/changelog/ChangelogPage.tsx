// src/features/changelog/ChangelogPage.tsx — /changelog (rótulo "Novidades"), pública.
//
// Por que existe: um app de CÓDIGO FECHADO feito por uma pessoa só não tem como oferecer auditoria
// do código. O que ele pode oferecer é PROVA DE VIDA — quem cogita confiar a própria rotina a um
// site desconhecido procura exatamente isso, e não achava.
//
// Fora do router de propósito (CONTRACTS §11: o router só monta logado) — o AuthGate pinta esta
// página em qualquer estado, e a navegação daqui é <a href>, como em /privacy e /terms.

import { useTranslation } from "react-i18next";
import { LegalShell } from "@/features/legal/LegalPage";
import "./changelog.css";

/** Uma entrada = um dia em que algo mudou para quem usa. Cada linha é UMA mudança, na voz do
 *  produto (o que mudou para você), nunca no vocabulário do commit.
 *
 *  As entradas ficam só em pt e en, e os outros idiomas caem no inglês. É deliberado: o cromo da
 *  página é i18n normal ×6, mas entrada de changelog é CONTEÚDO, e traduzir seis vezes toda semana
 *  mata a cadência — e a cadência é o valor inteiro desta página. Melhor uma linha em inglês toda
 *  semana do que seis traduções que param no segundo mês. */
interface Entrada {
  /** ISO 'YYYY-MM-DD' — a data manda na ordem e vira o rótulo, formatado no idioma da tela. */
  data: string;
  pt: string[];
  en: string[];
}

const ENTRADAS: Entrada[] = [
  {
    data: "2026-12-28",
    pt: [
      "Estudos voltou: aulas, provas, entregas e revisões, com o que é de hoje no Hoje.",
      "O Hoje mostra os próximos dias, com provas, entregas e tarefas com prazo.",
      "Dá para convidar um amigo direto para uma lista ou para as tarefas.",
      "XP, missões e placar saíram da tela; sua sequência continua.",
    ],
    en: [
      "Studies is back: classes, exams, assignments and reviews, with what's due today in Today.",
      "Today shows the coming days, with exams, assignments and tasks that have a deadline.",
      "You can invite a friend directly to a list or to your tasks.",
      "XP, quests and the scoreboard are off the screen; your streak stays.",
    ],
  },
  {
    data: "2026-12-04",
    pt: [
      "O app ficou mais enxuto: Assistente, Financeiro e Leitura saíram; Treino, Casa e Caderno estão fora por enquanto e vão voltar.",
    ],
    en: [
      "The app got leaner: Assistant, Finance and Reading are gone; Workout, Home and Notebook are away for now and will return.",
    ],
  },
  {
    data: "2026-08-13",
    pt: [
      "A tela se atualiza sozinha depois de uma mudança — acabou o F5.",
      "Na conta de demonstração, Sorteio, Caderno e Histórico aparecem com conteúdo de verdade, no idioma da tela.",
    ],
    en: [
      "The screen updates itself after a change — no more F5.",
      "In the demo account, Draw, Notebook and History now show real content, in the language of the screen.",
    ],
  },
  {
    data: "2026-08-12",
    pt: [
      "A Agenda carrega o mês inteiro numa requisição só, e abrir um dia deixou de ficar mais lento conforme o histórico cresce.",
    ],
    en: [
      "The Calendar loads a whole month in a single request, and opening a day no longer slows down as your history grows.",
    ],
  },
  {
    data: "2026-08-11",
    pt: [
      "Na Agenda, criar um evento é escrever no dia — sem botão no canto.",
      "Quem entra pela primeira vez não é mais recebido como quem já usava.",
      "No Google Calendar, o eutimea passa a pedir acesso apenas ao seu próprio calendário.",
    ],
    en: [
      "In the Calendar, creating an event means writing on the day — no button in the corner.",
      "First-time visitors are no longer greeted as returning ones.",
      "On Google Calendar, eutimea now asks for access to your own calendar only.",
    ],
  },
  {
    data: "2026-08-10",
    pt: [
      "Agenda nova: o mês cabe na tela e o dia escolhido fica aberto ao lado.",
      "Dá para trazer eventos de outro calendário — do Google ou de um link público do iCloud.",
      "Na rotina cíclica, a recorrência voltou a cair no dia certo.",
    ],
    en: [
      "New Calendar: the month fits on screen, with the selected day open beside it.",
      "You can bring in events from another calendar — Google, or a public iCloud link.",
      "In cyclic routines, recurrence falls on the right day again.",
    ],
  },
  {
    data: "2026-08-09",
    pt: [
      "Entrar com o Google.",
      "A Agenda sincroniza com o Google Calendar nos dois sentidos, e diz quando está em dia.",
      "Aniversários aparecem no calendário.",
      "Dá para escolher qual treino está valendo agora.",
    ],
    en: [
      "Sign in with Google.",
      "The Calendar syncs both ways with Google Calendar, and tells you when it's up to date.",
      "Birthdays show up on the calendar.",
      "You can choose which workout is currently active.",
    ],
  },
  {
    data: "2026-08-05",
    pt: [
      "Lembrete de evento por e-mail, nos seis idiomas.",
      "No Ritmo, a hora que você anota passa a valer.",
      "No Hoje, o card já concluído se recolhe quando você pede — nunca sozinho.",
      "O quadro de Tarefas acompanha a rotina ativa.",
    ],
    en: [
      "Event reminders by email, in all six languages.",
      "In Rhythm, the time you write down now counts.",
      "On Today, a finished card collapses when you ask — never on its own.",
      "The Tasks board follows the active routine.",
    ],
  },
  {
    data: "2026-08-04",
    pt: ["Importar e exportar o calendário em .ics."],
    en: ["Import and export your calendar as .ics."],
  },
  {
    data: "2026-08-01",
    pt: [
      "Todo o conteúdo que você escreve passou a ser guardado cifrado: título de evento, nome de tarefa, página do caderno, nome de área. No banco, nada disso está legível. As contas que já existiam foram convertidas no mesmo dia. Os detalhes estão na Política de Privacidade.",
    ],
    en: [
      "Everything you write is now stored encrypted: event titles, task names, notebook pages, area names. None of it is readable in the database. Existing accounts were converted the same day. Details are in the Privacy Policy.",
    ],
  },
  {
    data: "2026-07-29",
    pt: [
      "O Treino registra o que foi feito, não só o que estava prescrito.",
      "A tarefa ganhou “quando”.",
      "Em Estudos, a revisão deixou de sumir depois da prova.",
      "Em Compras, o total parou de fugir da tela.",
      "Em Leituras, a virada para a Estante avisa antes.",
    ],
    en: [
      "Workouts record what was actually done, not just what was planned.",
      "Tasks gained a “when”.",
      "In Studies, reviews stopped disappearing after the exam.",
      "In Shopping, the total stopped scrolling out of view.",
      "In Reading, moving a book to the Shelf now warns you first.",
    ],
  },
  {
    data: "2026-07-20",
    pt: ["O eutimea entrou no ar."],
    en: ["eutimea went live."],
  },
];

export function ChangelogPage() {
  const { t, i18n } = useTranslation();
  const idioma = i18n.language.split("-")[0];

  const rotuloDoDia = (iso: string) => {
    const [ano, mes, dia] = iso.split("-").map(Number);
    return new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long", year: "numeric" }).format(
      new Date(ano!, mes! - 1, dia!),
    );
  };

  return (
    <LegalShell title={t("changelog.title")} lede={t("changelog.lead")} updated={rotuloDoDia(ENTRADAS[0]!.data)}>
      <ol className="cl-list">
        {ENTRADAS.map((entrada) => (
          <li className="cl-entry" key={entrada.data}>
            {/* <time> com dateTime legível por máquina: a data é o eixo da página */}
            <time className="cl-date" dateTime={entrada.data}>
              {rotuloDoDia(entrada.data)}
            </time>
            <ul className="cl-lines">
              {(idioma === "pt" ? entrada.pt : entrada.en).map((linha) => (
                <li key={linha}>{linha}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </LegalShell>
  );
}
