// The routines below the weekly habits on the Routine tab: Home, Workout, College and whatever else the person made
// from a template. Each row says what today asks for, opens the routine and pauses it.
import { useState, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { getItemsForDate } from "@shared/engines";
import { timetableForDate } from "@shared/plannerConfig";
import { ROUTINE_TYPES } from "@shared/routinePause";
import { workoutForDate } from "@shared/workout";
import { SourceIcon } from "@/components/SourceIcon";
import { useDoneKeys } from "@/lib/completion";
import { matchScenario, useActiveScenario } from "@/lib/scenarios";
import { sourceColor, useSources, type SourceWithItems } from "@/lib/sources";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { useToday } from "@/lib/useToday";
import { NewRoutine } from "./NewRoutine";
import { PauseRoutine, usePauseLabel } from "./PauseRoutine";
import styles from "./routine.module.css";

function useTodayStatus(source: SourceWithItems): string {
  const { t } = useTranslation();
  const today = useToday();
  const done = useDoneKeys("").data;
  const paused = usePauseLabel(source);
  if (paused) return paused;
  if (!source.items.some((item) => !item.hidden) && source.type !== "planner") return t("routine.status.empty");
  if (source.type === "workout") {
    const lines = workoutForDate(source, source.items, done ?? new Set(), today);
    if (!lines.length) return t("routine.status.clear");
    if (lines.every((line) => line.done)) return t("routine.status.done");
    const next = lines.find((line) => !line.done)!;
    return t("routine.status.workout", {
      name: next.item.title.trim() || t("workout.sessionFallback", { letter: next.letter }),
    });
  }
  const lines = getItemsForDate(source, source.items, today);
  const open = lines.filter((line) => !done?.has(line.source_key)).length;
  const classes = source.type === "planner" ? timetableForDate(source.config, today).length : 0;
  if (open + classes > 0) return t("routine.status.due", { count: open + classes });
  return t(lines.length ? "routine.status.done" : "routine.status.clear");
}

function RoutineRow({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const status = useTodayStatus(source);
  return (
    <li className={styles.row} style={{ "--row-color": sourceColor(source) } as CSSProperties}>
      <Link className={styles.link} to="/source/$sourceId" params={{ sourceId: source.id }}>
        <span className={styles.icon} aria-hidden="true">
          <SourceIcon type={source.type} size={22} />
        </span>
        <span className={styles.copy}>
          <strong>{displaySourceTitle(source, t)}</strong>
          <small>{status}</small>
        </span>
      </Link>
      {source.shared_role !== "member" && <PauseRoutine source={source} />}
    </li>
  );
}

const LIST_ID = "routine-list";

/** Page title of the Routine tab. The weekly habits can fill a phone screen, so the other routines get a shortcut. */
export function RoutineTitle() {
  const { t } = useTranslation();
  return (
    <div className={styles.titleRow}>
      <h1 className={styles.pageTitle}>{t("nav.rhythm")}</h1>
      <button
        type="button"
        className={styles.jump}
        onClick={() => document.getElementById(LIST_ID)?.scrollIntoView({ block: "start" })}
      >
        {t("routine.listTitle")} <span aria-hidden="true">↓</span>
      </button>
    </div>
  );
}

export function RoutineList() {
  const { t } = useTranslation();
  const sources = useSources();
  const scenario = useActiveScenario();
  const [adding, setAdding] = useState(false);
  if (!sources.data) return null;
  const routines = sources.data
    .filter(
      (source) =>
        ROUTINE_TYPES.includes(source.type) && !source.hidden && !source.archived_at && matchScenario(source, scenario),
    )
    .sort((a, b) => a.position - b.position);
  return (
    <section id={LIST_ID} className={styles.section} aria-labelledby="routine-list-title">
      <header className={styles.head}>
        <div>
          <h2 id="routine-list-title">{t("routine.listTitle")}</h2>
          <p>{t("routine.listHelp")}</p>
        </div>
        {!adding && (
          <button type="button" className="eut-btn-outline" onClick={() => setAdding(true)}>
            + {t("routine.new")}
          </button>
        )}
      </header>
      {adding && <NewRoutine onClose={() => setAdding(false)} />}
      {routines.length > 0 && (
        <ul className={styles.list}>
          {routines.map((source) => (
            <RoutineRow key={source.id} source={source} />
          ))}
        </ul>
      )}
    </section>
  );
}
