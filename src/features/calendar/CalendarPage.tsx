// src/features/calendar/CalendarPage.tsx — rota /calendar. Acha-ou-cria o primeiro calendário e
// entrega a coleção própria à grade agregadora. Criar sob demanda evita o clique-morto inicial.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useCreateSource, SOURCE_COLORS } from "@/lib/sources";
import { useCalendarAgenda } from "@/lib/agenda";
import { useToday } from "@/lib/useToday";
import { isoDate } from "@shared/occurrence";
import { SharePanel } from "@/features/source/SharePanel";
import { CalendarView, loadView, viewDays } from "./CalendarView";
import { useWeekStart } from "./useWeekStart";
import { calendarSourcesForAgenda } from "@/lib/calendarSources";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import styles from "./calendar.module.css";
import { previousDate } from "./timeLayout";
import { useAuth } from "@/lib/auth";
import { stableRequestId } from "@/lib/stableRequest";

export function CalendarPage() {
  const { t } = useTranslation();
  const sources = useSources({ refetchOnMount: "always" });
  const createSource = useCreateSource();
  const creating = useRef(false);
  const [preparationFailed, setPreparationFailed] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const { data: user } = useAuth();

  // A grade só nasce depois que /sources responde, e antes disto a busca da agenda esperava por
  // ela pra saber quais calendários pedir: uma requisição inteira em fila no caminho crítico
  // (~420ms medidos do Brasil, com o primário do D1 em Newark). Agora a PÁGINA pede a mesma faixa
  // que a grade vai pedir, no mesmo instante que /sources sai — o escopo é "meus calendários", que
  // o servidor resolve sozinho. Quando a grade monta, a resposta já está no cache com a mesma
  // chave. Errar o palpite (semana começando fora do padrão do idioma) custa uma requisição extra,
  // nunca um dado errado: quem manda na faixa continua sendo a grade.
  const hoje = useToday();
  const weekStart = useWeekStart();
  const faixa = useMemo(() => {
    const dias = viewDays(loadView(), hoje, isoDate(hoje), weekStart);
    return { de: previousDate(isoDate(dias[0]!)), ate: isoDate(dias[dias.length - 1]!) };
  }, [weekStart, hoje]);
  useCalendarAgenda([], faixa.de, faixa.ate, useAccountTimeZone());

  // A Agenda é o lugar de TODOS os calendários acessíveis. Um calendário compartilhado não
  // substitui o próprio, mas também não pode sumir daqui depois de prometer "No Hoje".
  const calendars = calendarSourcesForAgenda(sources.data ?? []);
  const ownCalendar = calendars.find((source) => source.shared_role !== "member") ?? null;
  const calSource = ownCalendar ?? calendars[0] ?? null;

  // Só o servidor prova que a conta não tem calendário: réplica local ainda abrindo ou cache
  // guardado dizem "nenhum" antes de o servidor responder. Atualizamos na abertura mesmo com
  // cache recente. A tentativa automática e o retry usam a mesma identidade por conta.
  const remoteConfirmed = sources.isFetchedAfterMount && sources.fetchStatus === "idle" && !sources.isError;
  useEffect(() => {
    if (!user || !remoteConfirmed || ownCalendar || creating.current) return;
    creating.current = true;
    void stableRequestId("default-calendar", user.id)
      .then((request_id) =>
        createSource.mutate(
          // com `color` explícita: sem ela a fonte cai no padrão por POSIÇÃO, e aí reordenar as
          // fontes trocava a cor do calendário sozinho (além de deixar o seletor sem nada marcado).
          {
            type: "calendar",
            title: t("calendar.defaultTitle"),
            color: SOURCE_COLORS[0],
            category_ids: [],
            request_id,
          },
        ),
      )
      .catch(() => setPreparationFailed(true));
  }, [user, remoteConfirmed, ownCalendar, createSource, t]);

  if (!calSource) {
    const paused = sources.fetchStatus === "paused" || createSource.isPaused;
    const failed = sources.isError || createSource.isError || preparationFailed || paused;
    const retry = () => {
      creating.current = false;
      setPreparationFailed(false);
      createSource.reset();
      void sources.refetch();
    };
    return (
      <div className={`${styles.page} eut-cal-page`}>
        {failed ? (
          <div className={styles.openError}>
            <p role="alert">{t("calendar.openError")}</p>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={paused || sources.isFetching || createSource.isPending}
              onClick={retry}
            >
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p className="eut-cal-loading" role="status">
            {t("common.loading")}
          </p>
        )}
      </div>
    );
  }

  // Compartilhar o calendário próprio (não o compartilhado comigo): a rota /calendar não passa
  // pelo SourcePage. A ação fica no painel de calendários (reforma de 2026-11): no topo da tela
  // ela disputava com o mês e com as visões antes de a pessoa ter um evento sequer.
  const shareSource = ownCalendar ?? (calSource.shared_role !== "member" ? calSource : null);

  return (
    <div className={`${styles.page} eut-cal-page`}>
      {shareOpen && shareSource && <SharePanel source={shareSource} onLeave={() => setShareOpen(false)} />}
      <CalendarView
        sourceId={calSource.id}
        calendarSources={calendars}
        onShare={shareSource ? () => setShareOpen((v) => !v) : undefined}
        shareLabel={shareSource?.shared_role ? t("share.members") : t("share.share")}
      />
    </div>
  );
}
