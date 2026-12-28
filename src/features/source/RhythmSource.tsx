import activityStyles from "./rhythmActivity.module.css";
import tabs from "@/components/tabs.module.css";
import styles from "./rhythm.module.css";
import { RhythmActivityForm } from "./RhythmActivityForm";
import { FirstActionGuide } from "@/features/onboarding/FirstActionGuide";
import { RhythmNextPractice } from "./RhythmNextPractice";
import "@/components/DoneItem.css";
import { type Moment, getItemsForDate, compareRhythmOrder, MOMENTS, momentOfTime } from "@shared/engines";
import type { SourceWithItems } from "@/lib/sources";
import { useTranslation } from "react-i18next";
import { useToday } from "@/lib/useToday";
import { mondayOf, fromIso, isoDate } from "@shared/occurrence";
import { weekdayOrderFrom, weekStartDay } from "@shared/weekStart";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { useAddItem, useUpdateItem, useDeleteItem, useUpdateSource } from "@/lib/sources";
import { ReminderOffer } from "./ReminderOffer";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAccountTemporal } from "@/lib/useTemporal";
import { formatCalendarDay, formatCalendarShort } from "@/lib/temporal";
import { accountStartDay, rhythmDayMarkable } from "./rhythmWeek";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { askForRemindersAfterTimedSave } from "@/lib/nativeNotificationsBridge";
import type { SourceItem } from "@shared/types";
import { SectionHead, DelInline, QuickAddInline, SecDivider } from "./SourceItemControls";

const TONE_BY_MOMENT: Record<Moment, string> = { manha: "tranquilo", tarde: "foco", noite: "leve" };
interface AnchorItem {
  tag?: string;
  sub?: string;
}
interface MomentCfg {
  trigger?: string;
}
interface ReadingType {
  title: string;
  color?: string;
  freq: string;
  detail: string;
}
interface LawCard {
  title: string;
  items: string[];
}
interface MaintenanceCol {
  badge: string;
  items: string[];
}
interface MaintenanceCfg {
  title?: string;
  columns: MaintenanceCol[];
  note?: string;
}
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function RhythmSource({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const today = useToday(),
    currentMonday = mondayOf(today),
    todayIso = isoDate(today);
  // Revisão: dá para voltar às semanas anteriores (só leitura) e ver quanto do Ritmo aconteceu.
  // ?week=last abre direto na semana passada (aviso de segunda-feira no Hoje).
  const search = useSearch({ strict: false }) as { week?: string };
  const [weekOffset, setWeekOffset] = useState(() => (search.week === "last" ? -1 : 0));
  // A semana aparece a partir do início escolhido em Ajustes. As chaves continuam presas à segunda
  // (contrato `week-<segunda>-dow-N`), então uma semana visível pode cobrir duas segundas.
  const weekStart = useWeekStart(),
    weekOrder = weekdayOrderFrom(weekStart);
  const currentStart = weekStartDay(todayIso, weekStart);
  const start =
    weekOffset === 0
      ? currentStart
      : (() => {
          const d = fromIso(currentStart);
          d.setDate(d.getDate() + 7 * weekOffset);
          return isoDate(d);
        })();
  const pastWeek = weekOffset < 0;
  const since = accountStartDay(useAuth().data?.created_at, useAccountTimeZone());
  const firstWeek = !since || start <= weekStartDay(since, weekStart);
  const firstMonday = mondayOf(fromIso(start));
  const lastMonday = mondayOf(
    (() => {
      const d = fromIso(start);
      d.setDate(d.getDate() + 6);
      return d;
    })(),
  );
  const firstDone = useDoneKeys("week-" + firstMonday),
    lastDone = useDoneKeys("week-" + lastMonday);
  const firstToggle = useToggleCompletion("week-" + firstMonday),
    lastToggle = useToggleCompletion("week-" + lastMonday);
  const isDone = (key: string) => !!firstDone.data?.has(key) || !!lastDone.data?.has(key);
  const toggleFor = (key: string) => (key.includes("week-" + firstMonday + "-") ? firstToggle : lastToggle);
  const toggleError = firstToggle.isError || lastToggle.isError;
  const currentDoneKeys = useDoneKeys("week-" + currentMonday);
  const addItem = useAddItem(source.id),
    updateItem = useUpdateItem(source.id),
    deleteItem = useDeleteItem(source.id);
  const [view, setView] = useState<"week" | "activities">("week");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState(false);
  const busy = useRef(false),
    tabId = useId();
  const [focusTarget, setFocusTarget] = useState<{ id: string; itemId?: string; hidden?: boolean } | null>(null);
  const controlId = (action: string, item: SourceItem) => tabId + "-" + action + "-" + item.id;
  useLayoutEffect(() => {
    if (!focusTarget || pendingId !== null) return;
    if (view !== "activities") {
      setFocusTarget(null);
      return;
    }
    // Pause/resume can move a row between lists after the mutation resolves.
    // Wait for that row's final position before restoring keyboard focus.
    if (focusTarget.itemId) {
      const item = source.items.find((entry) => entry.id === focusTarget.itemId);
      if (!item || !!item.hidden !== focusTarget.hidden) return;
    }
    const control = document.getElementById(focusTarget.id);
    if (control) {
      control.focus();
      setFocusTarget(null);
    }
  }, [focusTarget, pendingId, source.items, view]);
  const orderedItems = source.items
    .filter((item) => item.kind !== "anchor")
    .sort((a, b) => a.position - b.position)
    .sort((a, b) =>
      compareRhythmOrder(
        { moment: a.payload.moment, time: a.payload.time },
        { moment: b.payload.moment, time: b.payload.time },
      ),
    );
  const activeItems = orderedItems.filter((item) => !item.hidden),
    pausedItems = orderedItems.filter((item) => item.hidden);
  // The ISO week and source keys keep their existing Monday reset contract.
  const weekDays = weekOrder.map((dow, index) => {
    const date = fromIso(start);
    date.setDate(date.getDate() + index);
    return { date, dow, lines: getItemsForDate(source, source.items, date) };
  });
  // Semanas anteriores usam as práticas e os dias atuais: a réplica local não guarda o histórico
  // da programação (isso fica nas Estatísticas). O texto de ajuda diz isso à pessoa.
  const weekItems = activeItems;
  // Resumo: práticas previstas até hoje (a semana inteira, se já passou) e quantas foram feitas.
  const planned = weekDays
    .filter(({ date }) => isoDate(date) <= todayIso && (!since || isoDate(date) >= since))
    .flatMap(({ lines }) => lines.filter((line) => weekItems.some((item) => item.id === line.item_id)));
  const plannedDone = planned.filter((line) => isDone(line.source_key)).length;
  const dateRange =
    formatCalendarShort(weekDays[0]!.date, i18n.language, temporal) +
    " – " +
    formatCalendarShort(weekDays[6]!.date, i18n.language, temporal);
  const fullDate = (date: Date) => formatCalendarDay(date, i18n.language, temporal);
  const daysOf = (item: SourceItem) => {
    const raw = item.payload.dow;
    const days =
      raw == null || raw === ""
        ? WEEK_ORDER
        : Array.isArray(raw)
          ? raw.length
            ? raw.map(Number)
            : WEEK_ORDER
          : [Number(raw)];
    return days.length === 7
      ? t("source.rhythm.everyDay")
      : weekOrder
          .filter((day) => days.includes(day))
          .map((day) => t("calendar.weekdayShort." + day))
          .join(" · ");
  };
  const metadata = (item: SourceItem) =>
    [
      daysOf(item),
      MOMENTS.includes(item.payload.moment as Moment) ? t("source.period." + item.payload.moment) : "",
      typeof item.payload.time === "string" ? item.payload.time : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const changeActivity = async (item: SourceItem, operation: "pause" | "resume" | "remove") => {
    if (busy.current) return;
    busy.current = true;
    setPendingId(item.id);
    setActionError(false);
    try {
      if (operation === "remove") await deleteItem.mutateAsync(item.id);
      else await updateItem.mutateAsync({ itemId: item.id, hidden: operation === "pause" });
      setRemovingId(null);
      setEditingItemId(null);
      setFocusTarget(
        operation === "remove"
          ? { id: tabId + "-activities" }
          : { id: controlId("state", item), itemId: item.id, hidden: operation === "pause" },
      );
    } catch {
      setActionError(true);
      setFocusTarget({ id: controlId(operation === "remove" ? "confirm" : "state", item) });
    } finally {
      busy.current = false;
      setPendingId(null);
    }
  };
  const activityList = (items: SourceItem[]) => (
    <ul className={styles.activities}>
      {items.map((item) => (
        <li key={item.id} className={styles.activity} data-paused={item.hidden ? "true" : "false"}>
          <div className={styles.activityRow}>
            <div className={styles.activityName}>
              <h3>{item.title}</h3>
              <p>{metadata(item)}</p>
            </div>
            <div className={styles.actions}>
              <button
                id={controlId("edit", item)}
                type="button"
                disabled={pendingId !== null}
                onClick={() => {
                  if (editingItemId === item.id) setFocusTarget({ id: controlId("edit", item) });
                  setEditingItemId(editingItemId === item.id ? null : item.id);
                  setRemovingId(null);
                  setActionError(false);
                }}
              >
                {t("rhythm.manage.edit")}
              </button>
              <button
                id={controlId("state", item)}
                type="button"
                disabled={pendingId !== null}
                onClick={() => void changeActivity(item, item.hidden ? "resume" : "pause")}
              >
                {pendingId === item.id
                  ? t("common.loading")
                  : t(item.hidden ? "rhythm.manage.resume" : "rhythm.manage.pause")}
              </button>
            </div>
          </div>
          {editingItemId === item.id && (
            <div className={styles.inlineEditor}>
              <RhythmItemEditor
                item={item}
                weekOrder={weekOrder}
                disabled={pendingId !== null}
                onSave={async (title, payload) => {
                  busy.current = true;
                  setPendingId(item.id);
                  try {
                    await updateItem.mutateAsync({ itemId: item.id, title, payload });
                    setEditingItemId(null);
                    setFocusTarget({ id: controlId("edit", item) });
                  } finally {
                    busy.current = false;
                    setPendingId(null);
                  }
                }}
                onClose={() => {
                  setEditingItemId(null);
                  setRemovingId(null);
                  setFocusTarget({ id: controlId("edit", item) });
                }}
              />
              {removingId === item.id ? (
                <div className={styles.removeConfirm} role="group" aria-label={t("rhythm.manage.remove")}>
                  <p>{t("rhythm.manage.removeHelp")}</p>
                  <div className={styles.actions}>
                    <button
                      id={controlId("confirm", item)}
                      type="button"
                      disabled={pendingId !== null}
                      onClick={() => void changeActivity(item, "remove")}
                    >
                      {pendingId === item.id ? t("common.loading") : t("rhythm.manage.remove")}
                    </button>
                    <button
                      type="button"
                      disabled={pendingId !== null}
                      onClick={() => {
                        setRemovingId(null);
                        setFocusTarget({ id: controlId("remove", item) });
                      }}
                    >
                      {t("common.cancel")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  id={controlId("remove", item)}
                  type="button"
                  className={styles.remove}
                  disabled={pendingId !== null}
                  onClick={() => {
                    setRemovingId(item.id);
                    setFocusTarget({ id: controlId("confirm", item) });
                  }}
                >
                  {t("rhythm.manage.remove")}
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  // Sem nenhum hábito o formulário abre a tela; com hábitos, a semana vem primeiro e o botão de
  // nova atividade fica depois dela (antes ocupava o topo, acima das abas).
  const intro = (
    <div className={styles.intro}>
      <RhythmActivityForm
        presentation="rhythm"
        draftId={"rhythm-activity-" + (source.scenario_id ?? "default")}
        initiallyOpen={orderedItems.length === 0}
        suggestions={t("rhythm.suggestions").split("|").filter(Boolean)}
        onSaved={() => setView("activities")}
        onAdd={(draft) =>
          addItem.mutateAsync({
            title: draft.title,
            kind: "slot",
            ...(draft.remote ? { request_id: draft.itemRequest } : {}),
            payload: {
              dow: draft.days,
              ...(draft.moment ? { moment: draft.moment } : {}),
              ...(draft.time ? { time: draft.time } : {}),
            },
          })
        }
      />
    </div>
  );
  return (
    <div className={styles.root}>
      <p className={styles.proposal}>{t("rhythm.proposal")}</p>
      <FirstActionGuide
        kind="rhythm"
        savedContent={
          <RhythmNextPractice source={source} today={today} doneKeys={currentDoneKeys.data} showTodayLink />
        }
      />
      {orderedItems.length === 0 && intro}
      <ReminderOffer />
      <div className={`${tabs.tabs} ${tabs.fill} ${styles.tabs}`} role="tablist" aria-label={t("rhythm.manage.views")}>
        {(["week", "activities"] as const).map((name) => (
          <button
            key={name}
            id={tabId + "-" + name}
            type="button"
            role="tab"
            aria-selected={view === name}
            aria-controls={tabId + "-panel"}
            tabIndex={view === name ? 0 : -1}
            onKeyDown={(event) => {
              if (
                event.key === "ArrowRight" ||
                event.key === "ArrowLeft" ||
                event.key === "Home" ||
                event.key === "End"
              ) {
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "week"
                    : event.key === "End"
                      ? "activities"
                      : view === "week"
                        ? "activities"
                        : "week";
                setView(next);
                document.getElementById(tabId + "-" + next)?.focus();
              }
            }}
            onClick={() => setView(name)}
          >
            {t("rhythm.manage." + name)}
          </button>
        ))}
      </div>
      <section
        className={styles.panel}
        id={tabId + "-panel"}
        role="tabpanel"
        aria-labelledby={tabId + "-" + view}
        tabIndex={0}
      >
        {view === "week" ? (
          <>
            <header className={`${styles.sectionHead} ${styles.weekHeadRow}`}>
              <div>
                <h2>
                  {weekOffset === 0
                    ? t("rhythm.manage.thisWeek")
                    : weekOffset === -1
                      ? t("rhythm.manage.lastWeek")
                      : dateRange}
                </h2>
                <p>
                  {weekOffset >= -1 && <>{dateRange} · </>}
                  {planned.length > 0
                    ? t("rhythm.manage.weekSummary", { done: plannedDone, count: planned.length })
                    : t("rhythm.manage.weekNothingPlanned")}
                </p>
              </div>
              <div className={styles.weekNav}>
                <button
                  type="button"
                  className="eut-btn-outline"
                  aria-label={t("rhythm.manage.prevWeek")}
                  title={t("rhythm.manage.prevWeek")}
                  disabled={weekOffset <= -52 || firstWeek}
                  onClick={() => setWeekOffset((offset) => offset - 1)}
                >
                  ‹
                </button>
                {weekOffset < 0 && (
                  <button type="button" className="eut-btn-outline" onClick={() => setWeekOffset(0)}>
                    {t("rhythm.manage.thisWeek")}
                  </button>
                )}
                <button
                  type="button"
                  className="eut-btn-outline"
                  aria-label={t("rhythm.manage.nextWeek")}
                  title={t("rhythm.manage.nextWeek")}
                  disabled={weekOffset >= 0}
                  onClick={() => setWeekOffset((offset) => Math.min(0, offset + 1))}
                >
                  ›
                </button>
              </div>
            </header>
            {pastWeek && <p className={styles.weekHelp}>{t("rhythm.manage.pastWeekHelp")}</p>}
            {weekItems.length === 0 ? (
              <div className={styles.empty}>
                <p>{t(pausedItems.length ? "rhythm.manage.allPaused" : "rhythm.manage.noActivities")}</p>
                <button type="button" className="eut-btn-outline" onClick={() => setView("activities")}>
                  {t("rhythm.manage.activities")}
                </button>
              </div>
            ) : (
              <div className={styles.week} role="table" aria-label={t("rhythm.manage.thisWeek")}>
                <div className={styles.weekHead} role="row">
                  <span role="columnheader">{t("rhythm.manage.activity")}</span>
                  <div className={styles.dayHead} role="presentation">
                    {weekDays.map(({ date, dow }) => (
                      <span key={dow} role="columnheader" data-today={isoDate(date) === todayIso}>
                        <b>{t("calendar.weekdayShort." + dow)}</b>
                        <small>{date.getDate()}</small>
                      </span>
                    ))}
                  </div>
                </div>
                {weekItems.map((item) => (
                  <div key={item.id} className={styles.weekRow} role="row">
                    <div className={styles.weekName} role="rowheader">
                      <strong>{item.title}</strong>
                      <small>{metadata(item)}</small>
                    </div>
                    <div className={styles.dayStrip} role="presentation">
                      {weekDays.map(({ date, dow, lines }) => {
                        const line = lines.find((entry) => entry.item_id === item.id),
                          done = !!line && isDone(line.source_key);
                        // Dia futuro ou de antes da conta: fica visível, sem aceitar marca (desmarcar uma marca antiga continua possível).
                        const locked = pastWeek || (!done && !rhythmDayMarkable(isoDate(date), todayIso, since));
                        return (
                          <div className={styles.day} role="cell" key={dow} data-today={isoDate(date) === todayIso}>
                            <span className={styles.mobileDay}>
                              {t("calendar.weekdayShort." + dow)}
                              <small>{date.getDate()}</small>
                            </span>
                            {line ? (
                              <label className={styles.check} data-done={done} data-locked={locked || undefined}>
                                <input
                                  type="checkbox"
                                  checked={done}
                                  disabled={locked}
                                  aria-label={item.title + ", " + fullDate(date)}
                                  onChange={() => {
                                    if (!locked)
                                      toggleFor(line.source_key).mutate({ source_key: line.source_key, done: !done });
                                  }}
                                />
                                <span aria-hidden="true">{done ? "✓" : ""}</span>
                              </label>
                            ) : (
                              <span className={styles.inactive} aria-label={t("rhythm.manage.notScheduled")}>
                                ·
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {toggleError && (
              <p className={styles.error} role="alert">
                {t("first.saveError")}
              </p>
            )}
          </>
        ) : (
          <>
            <header className={styles.sectionHead}>
              <div>
                <h2>{t("rhythm.manage.activities")}</h2>
                <p>{t("rhythm.manage.activitiesHelp")}</p>
              </div>
            </header>
            {activeItems.length ? (
              activityList(activeItems)
            ) : (
              <p className={styles.empty}>{t("rhythm.manage.noActiveActivities")}</p>
            )}
            {pausedItems.length > 0 && (
              <section className={styles.paused}>
                <h2>{t("rhythm.manage.paused")}</h2>
                <p>{t("rhythm.manage.pauseHelp")}</p>
                {activityList(pausedItems)}
              </section>
            )}
            {actionError && (
              <p className={styles.error} role="alert">
                {t("first.saveError")}
              </p>
            )}
          </>
        )}
      </section>
      {orderedItems.length > 0 && intro}
      <details className={styles.extras}>
        <summary>{t("rhythm.manage.settings")}</summary>
        <RhythmExtras source={source} />
      </details>
    </div>
  );
}

function RhythmExtras({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id),
    deleteItem = useDeleteItem(source.id);
  const color = source.color ?? "var(--accent)";
  const anchors = source.items.filter((item) => !item.hidden && item.kind === "anchor");
  const momentsCfg = source.config.moments as Record<string, MomentCfg> | undefined;
  const readingSystem = source.config.reading_system as ReadingType[] | undefined;
  const laws = source.config.laws as LawCard[] | undefined;
  const maintenance = source.config.maintenance as MaintenanceCfg | undefined;
  return (
    <div className={styles.extraContent}>
      <section>
        <SectionHead label={t("source.rhythm.anchors")} cap={t("source.rhythm.anchorsCap")} />
        <div className="src-anchor-row">
          {anchors.map((item) => {
            const cfg = item.payload as AnchorItem;
            return (
              <div key={item.id} className="src-anchor-card">
                {cfg.tag && (
                  <span className="src-anchor-tag" style={{ color, borderColor: color }}>
                    {cfg.tag}
                  </span>
                )}
                <div className="src-anchor-title">{item.title}</div>
                {cfg.sub && <div className="src-anchor-sub">{cfg.sub}</div>}
                <DelInline className="src-anchor-del" onDelete={() => deleteItem.mutateAsync(item.id)} />
              </div>
            );
          })}
          <QuickAddInline
            placeholder={t("source.addAnchor")}
            pending={addItem.isPending}
            onAdd={(title) => addItem.mutateAsync({ title, kind: "anchor", payload: {} })}
          />
        </div>
        {deleteItem.isError && (
          <p className={styles.error} role="alert">
            {t("source.changeError")}
          </p>
        )}
      </section>
      {MOMENTS.some((moment) => momentsCfg?.[moment]?.trigger) && (
        <section>
          <SectionHead label={t("source.rhythm.moments")} cap={t("source.rhythm.momentsCap")} />
          <div className="src-rhythm-grid">
            {MOMENTS.filter((moment) => momentsCfg?.[moment]?.trigger).map((moment) => (
              <div key={moment} className="src-rhythm-card">
                <h3>{t("source.period." + moment)}</h3>
                <p>{momentsCfg?.[moment]?.trigger}</p>
              </div>
            ))}
          </div>
        </section>
      )}
      {/* ── SISTEMA DE LEITURAS ──────────────────── */}
      {readingSystem && readingSystem.length > 0 && (
        <section>
          <SecDivider />
          <SectionHead label={t("source.rhythm.readingSystem")} />
          <div className="src-reading-grid">
            {readingSystem.map((rs, i) => (
              <div key={i} className="src-reading-card">
                <div className="src-reading-title">
                  <span
                    className="src-reading-gem"
                    aria-hidden="true"
                    style={{ background: rs.color ?? "var(--accent)" }}
                  />
                  {rs.title}
                </div>
                <div className="src-reading-freq" style={{ color: rs.color ?? "var(--accent)" }}>
                  {rs.freq}
                </div>
                <div className="src-reading-detail">{rs.detail}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── REGRAS ───────────────────────────────── */}
      {laws && laws.length > 0 && (
        <section>
          <SecDivider />
          <SectionHead label={t("source.rhythm.laws")} />
          <div className="src-laws-row">
            {laws.map((law, i) => (
              <div key={i} className="src-law-card">
                <div className="src-law-title">
                  <span className="src-law-gem" style={{ background: color }} />
                  {law.title}
                </div>
                {law.items.map((item, j) => (
                  <div key={j} className="src-law-item">
                    {item}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── MODO MANUTENÇÃO ──────────────────────── */}
      {maintenance && (
        <section>
          <SecDivider />
          <SectionHead label={t("source.rhythm.maintenance")} />
          <div className="src-maint-card">
            <div className="src-maint-title">{maintenance.title ?? t("source.rhythm.maintenanceTitle")}</div>
            <div className="src-maint-grid">
              {maintenance.columns.map((col, i) => (
                <div key={i} className="src-maint-col">
                  <div className="src-maint-badge">{col.badge}</div>
                  {col.items.map((item, j) => (
                    <div key={j} className="src-maint-item">
                      {item}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {maintenance.note && <p className="src-maint-note">{maintenance.note}</p>}
          </div>
        </section>
      )}

      <WakeSettings source={source} />
    </div>
  );
}

export function RhythmItemEditor({
  item,
  onSave,
  onClose,
  disabled = false,
  weekOrder = WEEK_ORDER,
}: {
  /** Ordem dos dias no seletor: o início da semana de Ajustes (quem chama resolve). */
  weekOrder?: number[];
  item: SourceItem;
  onSave: (title: string, payload: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState(item.title);
  const initialDays = (): Set<number> => {
    const d = item.payload.dow;
    if (d == null || d === "" || (Array.isArray(d) && d.length === 0)) return new Set(WEEK_ORDER);
    return new Set((Array.isArray(d) ? d : [d]).map(Number));
  };
  const [days, setDays] = useState<Set<number>>(initialDays);
  const [moment, setMoment] = useState<"" | Moment>(
    MOMENTS.includes(item.payload.moment as Moment) ? (item.payload.moment as Moment) : "",
  );
  const [time, setTime] = useState(typeof item.payload.time === "string" ? item.payload.time : "");
  // A reminder is its own field: `time` stays an annotation, never a schedule.
  const [remind, setRemind] = useState(typeof item.payload.remind === "string" ? item.payload.remind : "");
  const remindRef = useRef<HTMLInputElement>(null);
  const remindHintId = useId();
  const timeRef = useRef<HTMLInputElement>(null);
  const timeErrorId = useId();
  const titleId = useId();
  const [invalidTime, setInvalidTime] = useState(false);
  // Fechar devolve o foco a quem abriu (#63 B4): lido no render, antes do autoFocus do título.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if ((!document.activeElement || document.activeElement === document.body) && opener?.isConnected)
          opener.focus();
      });
    },
    [opener],
  );

  const toggleDay = (d: number) =>
    setDays((prev) => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d);
      else next.add(d);
      return next;
    });

  // mesma conversa do convite de criar: a hora só preenche período VAZIO; discordar é direito
  const setTimeSuggesting = (next: string) => {
    setTime(next);
    if (moment === "") {
      const suggested = momentOfTime(next);
      if (suggested) setMoment(suggested);
    }
  };
  const timeMoment = momentOfTime(time);
  const disagrees = moment !== "" && timeMoment !== null && timeMoment !== moment;

  const submit = async () => {
    const ti = title.trim();
    if (!ti || !days.size || pending || disabled) return;
    // A partially cleared native time can have value="" while badInput is true.
    // Only a valid empty field means the optional saved time should be removed.
    if (timeRef.current && !timeRef.current.validity.valid) {
      setInvalidTime(true);
      timeRef.current.focus();
      return;
    }
    if (remindRef.current && !remindRef.current.validity.valid) {
      remindRef.current.focus();
      return;
    }
    const validRemind = remindRef.current?.value ?? remind;
    const validTime = timeRef.current?.value ?? time;
    setInvalidTime(false);
    setPending(true);
    setFailed(false);
    const payload: Record<string, unknown> = { ...item.payload };
    if (days.size > 0) payload.dow = WEEK_ORDER.filter((d) => days.has(d));
    else delete payload.dow; // vazio = todo dia
    if (moment) payload.moment = moment;
    else delete payload.moment;
    if (validTime) payload.time = validTime;
    else delete payload.time;
    if (validRemind) payload.remind = validRemind;
    else delete payload.remind;
    try {
      await onSave(ti, payload);
      if (validRemind) askForRemindersAfterTimedSave();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    // Formulário de verdade: Enter em qualquer campo salva, não só no título (#63 B4).
    <form
      className={"src-wl-itemedit " + styles.editor}
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim() && days.size && !pending) void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h3 className={styles.editorTitle}>{t("source.editItem")}</h3>
      <fieldset disabled={pending || disabled}>
        <label htmlFor={titleId}>{t("first.activity")}</label>
        <input
          id={titleId}
          autoFocus
          className="src-wl-input"
          aria-label={t("first.activity")}
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("source.addItem")}
          // Enter no título salva direto (e não duplica com o envio implícito do formulário).
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <span>{t("first.days")}</span>
        <div className="src-wl-days" role="group" aria-label={t("source.rhythm.daysOpt")}>
          {weekOrder.map((d) => (
            <button
              key={d}
              type="button"
              className="src-wl-day-chip"
              aria-pressed={days.has(d)}
              onClick={() => toggleDay(d)}
            >
              {t(`calendar.weekdayShort.${d}`)}
            </button>
          ))}
        </div>
        <span className="src-wl-itemedit-hint">{days.size === 0 ? t("first.days") : ""}</span>
        <span>{t("source.rhythm.momentOpt")}</span>
        <div className="src-wl-moments" role="group" aria-label={t("source.rhythm.momentOpt")}>
          {MOMENTS.map((m) => (
            <button
              key={m}
              type="button"
              className="src-wl-moment"
              aria-pressed={moment === m}
              style={{ "--m": `var(--tone-${TONE_BY_MOMENT[m]})` } as React.CSSProperties}
              onClick={() => setMoment(moment === m ? "" : m)}
            >
              {t(`source.period.${m}`)}
            </button>
          ))}
        </div>
        <label className="src-wl-timefield">
          <span className="src-wl-timelabel">{t("source.rhythm.timeOpt")}</span>
          <input
            ref={timeRef}
            type="time"
            className="src-wl-time"
            value={time}
            aria-invalid={invalidTime || undefined}
            aria-describedby={invalidTime ? timeErrorId : undefined}
            onInput={(e) => {
              if (e.currentTarget.validity.valid) setInvalidTime(false);
            }}
            onChange={(e) => setTimeSuggesting(e.target.value)}
          />
        </label>
        {invalidTime && (
          <p id={timeErrorId} className={activityStyles.timeError} role="alert">
            {t("source.rhythm.timeInvalid")}
          </p>
        )}
        <label className="src-wl-timefield">
          <span className="src-wl-timelabel">{t("source.rhythm.remindOpt")}</span>
          <input
            ref={remindRef}
            type="time"
            className="src-wl-time"
            value={remind}
            aria-describedby={remindHintId}
            onChange={(e) => setRemind(e.target.value)}
          />
        </label>
        <span id={remindHintId} className="src-wl-itemedit-hint">
          {t("source.rhythm.remindHint")}
        </span>
        {disagrees && (
          <p className="src-convite-nudge">
            {t("source.rhythm.timeSuggests", { period: t(`source.period.${timeMoment}`) })}{" "}
            <button type="button" className="src-convite-nudge-go" onClick={() => setMoment(timeMoment)}>
              {t("source.rhythm.timeSuggestsGo")}
            </button>
          </p>
        )}
        {failed && <p role="alert">{t("first.saveError")}</p>}
        <div className="src-wl-addrow">
          <button type="submit" className="src-wl-ok" disabled={!title.trim() || !days.size || pending}>
            {t("common.save")}
          </button>
          <button type="button" className="src-wl-cancel" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function WakeSettings({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const updateSource = useUpdateSource();
  const wake = source.config.wake as { window?: string } | undefined;
  const enabled = !!wake;
  const [windowDraft, setWindowDraft] = useState(wake?.window ?? "");

  const setEnabled = (on: boolean) =>
    updateSource.mutate({
      id: source.id,
      config: { ...source.config, wake: on ? { window: windowDraft.trim() || undefined } : undefined },
    });
  const saveWindow = () => {
    if (!enabled) return;
    updateSource.mutate({
      id: source.id,
      config: { ...source.config, wake: { window: windowDraft.trim() || undefined } },
    });
  };

  return (
    <section className="src-wake-manage">
      <div className="src-wake-head">
        <span className="src-wake-title">{t("source.rhythm.wakeLabel")}</span>
        <button
          type="button"
          className="src-wake-toggle"
          data-on={enabled ? "1" : "0"}
          onClick={() => setEnabled(!enabled)}
        >
          {enabled ? t("source.rhythm.wakeDisable") : t("source.rhythm.wakeEnable")}
        </button>
      </div>
      <p className="src-wake-hint">{t("source.rhythm.wakeHint")}</p>
      {enabled && (
        <input
          className="src-wake-input"
          value={windowDraft}
          onChange={(e) => setWindowDraft(e.target.value)}
          placeholder={t("source.rhythm.wakeWindowPh")}
          onBlur={saveWindow}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      )}
    </section>
  );
}
