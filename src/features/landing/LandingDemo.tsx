import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LandingIcon } from "./LandingIcon";

/**
 * An ordinary day, for the person to check before creating an account: each line comes from a part of the app and
 * all appear together, as on Today. Nothing here touches account data.
 */
type Period = "morning" | "afternoon" | "night";
type Line = { id: string; source: "rhythm" | "planner" | "tasks" | "calendar" | "shopping"; time?: string };

const DAY: { period: Period; lines: Line[] }[] = [
  {
    period: "morning",
    lines: [
      { id: "stretch", source: "rhythm" },
      { id: "exercises", source: "planner" },
    ],
  },
  {
    period: "afternoon",
    lines: [
      { id: "dentist", source: "calendar", time: "15:00" },
      { id: "bill", source: "tasks" },
    ],
  },
  {
    period: "night",
    lines: [
      { id: "coffee", source: "shopping" },
      { id: "read", source: "rhythm" },
    ],
  },
];
const TOTAL = DAY.reduce((sum, { lines }) => sum + lines.length, 0);

export function LandingDemo() {
  const { t } = useTranslation();
  const [marked, setMarked] = useState<Record<string, boolean>>({ stretch: true });
  const done = Object.values(marked).filter(Boolean).length;
  const status = done === TOTAL ? t("lp.day.complete") : t("lp.day.count", { done, total: TOTAL });

  return (
    <div className="ld-day">
      <div className="ld-day-head">
        <h3>{t("lp.day.title")}</h3>
        <p role="status">{status}</p>
      </div>
      {DAY.map(({ period, lines }) => (
        <div className="ld-day-part" key={period}>
          <h4>{t(`lp.week.${period}`)}</h4>
          <ul>
            {lines.map(({ id, source, time }) => {
              const on = !!marked[id];
              return (
                <li key={id}>
                  <button
                    type="button"
                    className="ld-day-line"
                    aria-pressed={on}
                    onClick={() => setMarked((m) => ({ ...m, [id]: !on }))}
                  >
                    <span className="ld-day-check" aria-hidden="true">
                      {on && <LandingIcon name="check" />}
                    </span>
                    <span className="ld-day-name">
                      {time && <time>{time}</time>}
                      <span>{t(`lp.day.${id}`)}</span>
                    </span>
                    <small>{t(`source.type.${source}`)}</small>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
