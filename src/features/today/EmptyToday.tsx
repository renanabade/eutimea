// src/features/today/EmptyToday.tsx — estado vazio do Today.
// Sem fontes → os primeiros passos (Ritmo, tarefa, compromisso), dispensáveis: nada é obrigatório.
// Com fontes mas nada hoje, ou com os primeiros passos dispensados → mensagem anti-tóxica.

import { ReformNotice } from "./ReformNotice";
import { WhatsNewNotice } from "./WhatsNewNotice";
import { useTranslation } from "react-i18next";
import { formatTodayDate } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useToday } from "@/lib/useToday";
import { ShareRequests } from "@/features/share/ShareRequests";
import { StartPath } from "./StartPath";
import styles from "./today.module.css";

export function EmptyToday({ hasSources, children }: { hasSources: boolean; children?: React.ReactNode }) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const dateCaption = formatTodayDate(today, i18n.language, useAccountTemporal());
  // Conta sem nada: os primeiros passos, ou (dispensados) a proposta com o caminho do primeiro hábito.
  const showStart = !hasSources;

  return (
    <section className={`${styles.page} eut-today eut-today--empty`}>
      <header className="eut-hero eut-hero--empty">
        <h1 className="eut-hero-headline eut-type-page-title">{t("today.title")}</h1>
        <p className="eut-hero-caption">{dateCaption}</p>
        {!showStart && <p className="eut-hero-caption eut-hero-caption--empty">{t("today.empty")}</p>}
      </header>
      <ReformNotice />
      {/* No Hoje vazio as novidades não abrem (só gravam o marco das contas novas). */}
      <WhatsNewNotice hasRhythmItem={false} />
      {showStart && <StartPath />}
      <ShareRequests />
      {children}
    </section>
  );
}
