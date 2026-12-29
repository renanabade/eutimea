// src/features/today/TodayPriorities.tsx: DAY PRIORITIES (CONTRACTS §18). Up to three things that matter today,
// picked from what is already on Today. Picking does not complete; checking the row completes it through the same
// path as the rest of Today. The card only exists with something chosen; the invitation is a small button next to
// "Something just for today", and the choice opens in a sheet, so the top of Today goes straight to the cards.
import { useTranslation } from "react-i18next";
import { DoneItem } from "@/components/DoneItem";
import { Sheet } from "@/components/Sheet";
import { useTodayPriorities } from "@/lib/todayPriorities";
import styles from "./priorities.module.css";

export interface PriorityCandidate {
  source_key: string;
  title: string;
  color?: string;
}

interface PrioritiesProps {
  date: string;
  candidates: PriorityCandidate[];
  isDone: (key: string) => boolean;
}

function useChosen({ date, candidates }: PrioritiesProps) {
  const priorities = useTodayPriorities(date);
  const byKey = new Map(candidates.map((line) => [line.source_key, line]));
  const chosen = priorities.keys.map((key) => byKey.get(key)).filter((line): line is PriorityCandidate => !!line);
  return { ...priorities, chosen };
}

/** The invitation. Only when there is something to pick: with a single thing in the day, a priority does not help. */
export function ChoosePriorities({ onOpen, ...props }: PrioritiesProps & { onOpen: () => void }) {
  const { t } = useTranslation();
  const { ready, chosen } = useChosen(props);
  if (!ready || chosen.length > 0 || props.candidates.filter((line) => !props.isDone(line.source_key)).length < 2)
    return null;
  return (
    <button type="button" className="eut-quickadd" onClick={onOpen}>
      {t("today.priorities.choose")}
    </button>
  );
}

export function TodayPriorities({
  onToggle,
  onEdit,
  ...props
}: PrioritiesProps & { onToggle: (key: string, next: boolean) => void; onEdit: () => void }) {
  const { t } = useTranslation();
  const { ready, chosen } = useChosen(props);
  const { isDone } = props;
  if (!ready || chosen.length === 0) return null;
  const done = chosen.filter((line) => isDone(line.source_key)).length;
  return (
    <section className={styles.box} aria-label={t("today.priorities.title")}>
      <div className={styles.head}>
        <h2 className={styles.title}>{t("today.priorities.title")}</h2>
        <span className={styles.count}>{t("today.priorities.count", { done, total: chosen.length })}</span>
        <button type="button" className={styles.action} onClick={onEdit}>
          {t("today.priorities.edit")}
        </button>
      </div>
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
    </section>
  );
}

export function PrioritiesSheet({ onClose, ...props }: PrioritiesProps & { onClose: () => void }) {
  const { t } = useTranslation();
  const { keys, toggle, full, chosen } = useChosen(props);
  const { isDone, candidates } = props;
  const pickable = [
    ...chosen.filter((line) => isDone(line.source_key)),
    ...candidates.filter((line) => !isDone(line.source_key)),
  ];
  return (
    <Sheet label={t("today.priorities.title")} onClose={onClose}>
      <h2 className={styles.sheetTitle}>{t("today.priorities.title")}</h2>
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
      <button type="button" className={styles.sheetDone} onClick={onClose}>
        {t("today.priorities.done")}
      </button>
    </Sheet>
  );
}
