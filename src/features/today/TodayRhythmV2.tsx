import { SwipeRow } from "@/components/SwipeRow";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { MOMENTS, getItemsForDate, type Moment, type TodayLine } from "@shared/engines";
import type { SourceWithItems } from "@/lib/sources";
import { PeriodIcon } from "@/components/PeriodIcon";
import { CompleteDays, DayProgressBar } from "./CompleteDays";
import { rhythmPeriodComplete } from "./rhythmPeriodComplete";
import { useToday } from "@/lib/useToday";
import { RhythmNextPractice } from "@/features/source/RhythmNextPractice";
import { ReminderOffer } from "@/features/source/ReminderOffer";
import { fromIso, isoDate, mondayOf } from "@shared/occurrence";
import { setTodayCreditOptimistically, useDoneKeys } from "@/lib/completion";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { accountStartDay } from "@/features/source/rhythmWeek";

/** Segunda-feira: uma linha com o que a semana passada rendeu, levando à revisão no Ritmo. */
function LastWeekReview({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const today = useToday();
  const lastMonday = fromIso(mondayOf(today));
  lastMonday.setDate(lastMonday.getDate() - 7);
  const done = useDoneKeys("week-" + isoDate(lastMonday)).data;
  const since = accountStartDay(useAuth().data?.created_at);
  if (!done) return null;
  const active = new Set(source.items.filter((item) => !item.hidden && item.kind !== "anchor").map((item) => item.id));
  const planned = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(lastMonday);
    date.setDate(date.getDate() + index);
    if (since && isoDate(date) < since) return [];
    return getItemsForDate(source, source.items, date).filter((line) => active.has(line.item_id));
  }).flat();
  if (planned.length === 0) return null;
  const doneCount = planned.filter((line) => done.has(line.source_key)).length;
  // Semana sem nada feito não abre a segunda com um placar de falha: fica só o convite para rever.
  if (doneCount === 0) {
    return (
      <p className="eut-rhythm-v2-review">
        <Link to="/source/$sourceId" params={{ sourceId: source.id }} search={{ week: "last" } as never}>
          {t("today.lastWeekReviewOnly")} →
        </Link>
      </p>
    );
  }
  const summary = t("rhythm.manage.weekSummary", { done: doneCount, count: planned.length });
  return (
    <p className="eut-rhythm-v2-review">
      {t("today.lastWeekReview", { summary })}
      {" · "}
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} search={{ week: "last" } as never}>
        {t("today.lastWeekReviewOpen")} →
      </Link>
    </p>
  );
}

const TONE_BY_MOMENT: Record<Moment, string> = {
  manha: "tranquilo",
  tarde: "foco",
  noite: "leve",
};

export function TodayRhythmV2({
  source,
  lines,
  isDone,
  onToggle,
  nowMoment,
  dayProgress = false,
}: {
  source: SourceWithItems;
  /** A partir do 2º dia contado (R2-09): barra do dia e "Dia perfeito". */
  dayProgress?: boolean;
  lines: TodayLine[];
  isDone: (key: string) => boolean;
  onToggle: (key: string, next: boolean) => void;
  nowMoment?: Moment | null;
}) {
  const { t } = useTranslation();
  // Comemoração da marca (Energia, 2026-11-28): só a linha recém-marcada pula e solta faíscas;
  // quem já abre marcado não anima.
  const [cheer, setCheer] = useState<string | null>(null);
  const cheerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (cheerTimer.current) clearTimeout(cheerTimer.current);
    },
    [],
  );
  const qc = useQueryClient();
  const toggle = (key: string, next: boolean) => {
    // A sequência acende no toque (a marca chega ao servidor segundos depois) e apaga se a última
    // prática de hoje for desmarcada.
    if (next) setTodayCreditOptimistically(qc, isoDate(today), true);
    else if (!lines.some((line) => line.source_key !== key && isDone(line.source_key)))
      setTodayCreditOptimistically(qc, isoDate(today), false);
    if (next) {
      setCheer(key);
      if (cheerTimer.current) clearTimeout(cheerTimer.current);
      cheerTimer.current = setTimeout(() => setCheer(null), 900);
    }
    onToggle(key, next);
  };
  // Horário do lembrete de cada hábito ("Lembrar às"), para a linha do Hoje.
  const reminders = new Map(
    source.items.map(
      (item) =>
        [item.id, typeof item.payload.remind === "string" && item.payload.remind ? item.payload.remind : null] as const,
    ),
  );
  const today = useToday();
  const noPeriod = lines.filter((line) => !line.moment);
  const doneCount = lines.filter((line) => isDone(line.source_key)).length;
  const periods = MOMENTS.filter((moment) => lines.some((line) => line.moment === moment));

  return (
    <section className="eut-rhythm-v2" aria-label={displaySourceTitle(source, t)}>
      <header className="eut-rhythm-v2-head">
        <span className="eut-rhythm-v2-identity">
          <span role="heading" aria-level={2}>
            {displaySourceTitle(source, t)}
          </span>
        </span>
        {/* Os dias completos moram aqui, no card de onde vêm: um dia completo é este Ritmo todo
            marcado. No celular descem para uma fileira própria (completeDays.module.css). */}
        <CompleteDays sourceId={source.id} done={doneCount} total={lines.length} dayProgress={dayProgress} />
        <div className="eut-rhythm-v2-actions">
          <Link
            to="/source/$sourceId"
            params={{ sourceId: source.id }}
            className="eut-rhythm-v2-open eut-pill-quiet"
            aria-label={t("today.openRhythm")}
          >
            <span className="eut-rhythm-v2-open-label">{t("rhythm.openWeek")}</span>
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </header>
      {dayProgress && <DayProgressBar done={doneCount} total={lines.length} />}
      {today.getDay() === 1 && <LastWeekReview source={source} />}

      {lines.length === 0 && <RhythmNextPractice source={source} today={today} />}
      {lines.length > 0 && (
        <div
          className="eut-rhythm-v2-periods"
          data-columns={Math.max(1, periods.length)}
          style={{ "--rhythm-period-columns": Math.max(1, periods.length) } as CSSProperties}
        >
          {periods.map((moment) => {
            const tone = TONE_BY_MOMENT[moment];
            const items = lines.filter((line) => line.moment === moment);
            const current = moment === nowMoment;
            const past = nowMoment != null && MOMENTS.indexOf(moment) < MOMENTS.indexOf(nowMoment);
            // Madrugada (00h-06h) não é uma coluna própria — nowMoment vem null e as três ficavam
            // sem nenhum sinal, como se o dia ainda não tivesse começado. A Manhã (1ª da grade) vira
            // "a seguir": um aceno mais quieto que "agora", não uma segunda coluna corrente.
            const next = nowMoment == null && moment === MOMENTS[0];
            const settled = rhythmPeriodComplete(items, isDone);
            return (
              <article
                key={moment}
                className="eut-rhythm-v2-period"
                data-current={current ? "1" : "0"}
                data-past={past ? "1" : "0"}
                data-next={next ? "1" : "0"}
                style={{ "--period-tone": `var(--tone-${tone})` } as CSSProperties}
              >
                <div className="eut-rhythm-v2-label">
                  <span className="eut-rhythm-v2-glyph" aria-hidden="true">
                    <PeriodIcon moment={moment} />
                  </span>
                  <span>{t(`today.period.${moment}`)}</span>
                  {settled && (
                    <span className="eut-rhythm-v2-settled" role="img" aria-label={t("common.done")}>
                      ✓
                    </span>
                  )}
                  {current && <span className="eut-rhythm-v2-now">· {t("today.nowTag")}</span>}
                  {next && <span className="eut-rhythm-v2-now eut-rhythm-v2-next">· {t("today.nextTag")}</span>}
                </div>

                <div className="eut-rhythm-v2-list">
                  {items.map((line) => {
                    const done = isDone(line.source_key);
                    return (
                      <SwipeRow
                        key={line.source_key}
                        right={{
                          label: t(done ? "today.swipeUndo" : "today.swipeDone"),
                          onTrigger: () => toggle(line.source_key, !done),
                        }}
                      >
                        <label
                          className="eut-rhythm-v2-item"
                          data-done={done ? "1" : "0"}
                          data-cheer={cheer === line.source_key && done ? "1" : undefined}
                        >
                          <input
                            type="checkbox"
                            className="eut-rhythm-v2-input"
                            checked={done}
                            onChange={() => toggle(line.source_key, !done)}
                          />
                          <span className="eut-rhythm-v2-copy">
                            <span className="eut-rhythm-v2-task">{line.title}</span>
                            {line.time && <span className="eut-rhythm-v2-time">{line.time}</span>}
                            {/* Hábito com lembrete ligado: o horário do aviso aparece na linha, com o sino. */}
                            {reminders.get(line.item_id) && (
                              <span
                                className="eut-rhythm-v2-time eut-rhythm-v2-remind"
                                aria-label={t("today.remindAt", { time: reminders.get(line.item_id) })}
                              >
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1.2 1.5H2.8zM6.6 14h2.8" />
                                </svg>
                                {reminders.get(line.item_id)}
                              </span>
                            )}
                          </span>
                          <span className="eut-rhythm-v2-check" aria-hidden="true">
                            {done ? "✓" : ""}
                          </span>
                        </label>
                      </SwipeRow>
                    );
                  })}
                </div>
              </article>
            );
          })}

          {noPeriod.length > 0 && (
            <article
              className="eut-rhythm-v2-period eut-rhythm-v2-period--free"
              style={{ "--period-tone": "var(--tone-livre)" } as CSSProperties}
            >
              <div className="eut-rhythm-v2-label">
                <span className="eut-rhythm-v2-glyph" aria-hidden="true">
                  ·
                </span>
                <span>{t("today.period.none")}</span>
              </div>
              <div className="eut-rhythm-v2-list">
                {noPeriod.map((line) => {
                  const done = isDone(line.source_key);
                  return (
                    <SwipeRow
                      key={line.source_key}
                      right={{
                        label: t(done ? "today.swipeUndo" : "today.swipeDone"),
                        onTrigger: () => toggle(line.source_key, !done),
                      }}
                    >
                      <label
                        className="eut-rhythm-v2-item"
                        data-done={done ? "1" : "0"}
                        data-cheer={cheer === line.source_key && done ? "1" : undefined}
                      >
                        <input
                          type="checkbox"
                          className="eut-rhythm-v2-input"
                          checked={done}
                          onChange={() => toggle(line.source_key, !done)}
                        />
                        <span className="eut-rhythm-v2-copy">
                          <span className="eut-rhythm-v2-task">{line.title}</span>
                          {line.time && <span className="eut-rhythm-v2-time">{line.time}</span>}
                          {/* Hábito com lembrete ligado: o horário do aviso aparece na linha, com o sino. */}
                          {reminders.get(line.item_id) && (
                            <span
                              className="eut-rhythm-v2-time eut-rhythm-v2-remind"
                              aria-label={t("today.remindAt", { time: reminders.get(line.item_id) })}
                            >
                              <svg viewBox="0 0 16 16" aria-hidden="true">
                                <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1.2 1.5H2.8zM6.6 14h2.8" />
                              </svg>
                              {reminders.get(line.item_id)}
                            </span>
                          )}
                        </span>
                        <span className="eut-rhythm-v2-check" aria-hidden="true">
                          {done ? "✓" : ""}
                        </span>
                      </label>
                    </SwipeRow>
                  );
                })}
              </div>
            </article>
          )}
        </div>
      )}
      {/* O convite de lembrete vem depois do que há para marcar (AGENTS: o Hoje mostra primeiro o
          que marcar, depois convites). Abrir o app no dia seguinte começa pelo hábito, não pela oferta. */}
      <ReminderOffer />
    </section>
  );
}
