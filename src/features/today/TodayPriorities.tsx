// src/features/today/TodayPriorities.tsx: DAY PRIORITIES (CONTRACTS §18). Up to three things that matter today,
// picked from what is already on Today. Picking does not complete; checking the row completes it through the same
// path as the rest of Today.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DoneItem } from "@/components/DoneItem";
import { useTodayPriorities } from "@/lib/todayPriorities";
import styles from "./priorities.module.css";

export interface PriorityCandidate {
  source_key: string;
  title: string;
  color?: string;
}

export function TodayPriorities({
  date,
  candidates,
  isDone,
  onToggle,
}: {
  date: string;
  candidates: PriorityCandidate[];
  isDone: (key: string) => boolean;
  onToggle: (key: string, next: boolean) => void;
}) {
  const { t } = useTranslation();
  const { keys, ready, toggle, full } = useTodayPriorities(date);
  const [editing, setEditing] = useState(false);
  const byKey = new Map(candidates.map((line) => [line.source_key, line]));
  const chosen = keys.map((key) => byKey.get(key)).filter((line): line is PriorityCandidate => !!line);
  const open = candidates.filter((line) => !isDone(line.source_key));
  if (!ready) return null;

  if (!editing && chosen.length === 0) {
    // Only invite when there is something to pick: with a single thing in the day, a priority does not help.
    if (open.length < 2) return null;
    return (
      <button type="button" className={styles.start} onClick={() => setEditing(true)}>
        {t("today.priorities.choose")}
      </button>
    );
  }

  const done = chosen.filter((line) => isDone(line.source_key)).length;
  const pickable = [...chosen.filter((line) => isDone(line.source_key)), ...open];
  return (
    <section className={styles.box} aria-label={t("today.priorities.title")}>
      <div className={styles.head}>
        <h2 className={styles.title}>
          {t("today.priorities.title")}
          {!editing && chosen.length > 0 && (
            <span className={styles.count}>{t("today.priorities.count", { done, total: chosen.length })}</span>
          )}
        </h2>
        <button
          type="button"
          className={styles.action}
          aria-expanded={editing}
          onClick={() => setEditing((value) => !value)}
        >
          {t(editing ? "today.priorities.done" : "today.priorities.edit")}
        </button>
      </div>
      {editing ? (
        <>
          <p className={styles.hint}>{t(full ? "today.priorities.full" : "today.priorities.hint")}</p>
          <ul className={styles.list}>
            {pickable.map((line) => {
              const position = keys.indexOf(line.source_key);
              const pressed = position >= 0;
              return (
                <li key={line.source_key}>
                  <button
                    type="button"
                    className={styles.pick}
                    aria-pressed={pressed}
                    disabled={!pressed && full}
                    onClick={() => toggle(line.source_key)}
                  >
                    <span className={styles.pickMark} aria-hidden="true">
                      {pressed ? position + 1 : ""}
                    </span>
                    <span className={styles.pickTitle}>{line.title}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <ul className={styles.list}>
          {chosen.map((line) => (
            <li key={line.source_key}>
              <DoneItem
                title={line.title}
                done={isDone(line.source_key)}
                onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
                color={line.color}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
