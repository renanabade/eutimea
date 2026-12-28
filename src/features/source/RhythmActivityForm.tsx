import { useId, useRef, useState } from "react";
import { weekdayOrderFrom } from "@shared/weekStart";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import { useTranslation } from "react-i18next";
import { MOMENTS, type Moment } from "@shared/engines";
import { useUpdateItem } from "@/lib/sources";
import { useActionDraft } from "@/features/onboarding/useActionDraft";
import { saveRhythmActivity, type ActivityDraft, type ActivityReceipt } from "./rhythmActivitySubmission";
import styles from "./rhythmActivity.module.css";

export type { ActivityDraft, ActivityReceipt } from "./rhythmActivitySubmission";
const empty = (): ActivityDraft => ({
  title: "",
  days: [],
  moment: "",
  time: "",
  sourceRequest: crypto.randomUUID(),
  itemRequest: crypto.randomUUID(),
});

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

export function RhythmActivityForm({
  onAdd,
  onConfirmed,
  onSaved,
  onPendingChange,
  initiallyOpen = false,
  draftId = "rhythm-activity-default",
  remote = false,
  presentation = "default",
  submitLabel,
  suggestions = [],
  everyDay = false,
}: {
  /** Começa com todos os dias escolhidos: no primeiro hábito, um toque a menos até criar. */
  everyDay?: boolean;
  onAdd: (draft: ActivityDraft) => Promise<ActivityReceipt>;
  onConfirmed?: (receipt: ActivityReceipt) => void;
  onSaved?: (receipt: ActivityReceipt) => void;
  onPendingChange?: (pending: boolean) => void;
  initiallyOpen?: boolean;
  draftId?: string;
  remote?: boolean;
  presentation?: "default" | "onboarding" | "rhythm";
  submitLabel?: string;
  suggestions?: string[];
}) {
  const { t } = useTranslation();
  const update = useUpdateItem("");
  const fieldId = useId();
  const {
    draft,
    setDraft,
    ready,
    error: draftError,
    checkpoint,
    reset,
  } = useActionDraft(draftId, () => ({ ...empty(), remote, ...(everyDay ? { days: EVERY_DAY } : {}) }));
  const [open, setOpen] = useState(initiallyOpen);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const week = weekdayOrderFrom(useWeekStart());
  // No primeiro hábito (Hoje e Ritmo vazios, já marcado para todo dia) os dias e o horário ficam recolhidos numa linha.
  const compactDays = !!everyDay;
  const submit = async () => {
    if (!ready || !draft.title.trim() || !draft.days.length || busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    onPendingChange?.(true);
    try {
      const receipt = await saveRhythmActivity({
        draft,
        checkpoint,
        add: onAdd,
        update: update.mutateAsync,
        onConfirmed,
        reset: () => reset({ afterSave: true }),
      });
      setOpen(false);
      onSaved?.({ item: receipt.item });
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
      onPendingChange?.(false);
    }
  };
  if (!open && !draft.title)
    return (
      <button
        className={`${presentation === "rhythm" ? "eut-btn-solid " + styles.rhythmAdd : "eut-btn-outline"} ${styles.add}`}
        type="button"
        onClick={() => setOpen(true)}
      >
        + {t("source.rhythm.newHabit")}
      </button>
    );
  return (
    <form
      className={`${styles.form}${presentation === "onboarding" ? ` ${styles.onboarding}` : presentation === "rhythm" ? ` ${styles.rhythm}` : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {presentation === "rhythm" && <h2 className={styles.heading}>{t("source.rhythm.newHabit")}</h2>}
      <fieldset disabled={!ready || pending}>
        <div className={styles.field}>
          <label htmlFor={fieldId}>{t("first.activity")}</label>
          <input
            id={fieldId}
            autoFocus={presentation !== "onboarding"}
            required
            maxLength={200}
            aria-describedby={`${fieldId}-help`}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder={t("first.activityPlaceholder")}
          />
          <small id={`${fieldId}-help`} className={styles.help}>
            {t("first.habitHelp")}
          </small>
        </div>
        {suggestions.length > 0 && (
          <div className={styles.suggestions}>
            {suggestions.map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => setDraft({ ...draft, title: suggestion })}>
                {suggestion}
              </button>
            ))}
          </div>
        )}
        {compactDays ? (
          <details className={styles.when}>
            <summary>
              {draft.days.length === 7 ? t("first.daysEvery") : t("first.daysSome", { count: draft.days.length })}
            </summary>
            <div className={styles.field}>
              <span id={`${fieldId}-days`}>{t("first.days")}</span>
              <div className={styles.days} role="group" aria-labelledby={`${fieldId}-days`}>
                {week.map((day) => (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={draft.days.includes(day)}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day],
                      })
                    }
                  >
                    {t(`calendar.weekdayShort.${day}`)}
                  </button>
                ))}
              </div>
              <button
                className={`eut-btn-outline ${styles.allDays}`}
                type="button"
                aria-pressed={draft.days.length === 7}
                onClick={() => setDraft({ ...draft, days: draft.days.length === 7 ? [] : week })}
              >
                {t("source.rhythm.everyDay")}
              </button>
            </div>
            <div className={styles.options}>
              <label className={styles.field}>
                {t("source.rhythm.momentOpt")}
                <select
                  value={draft.moment}
                  onChange={(e) => setDraft({ ...draft, moment: e.target.value as Moment | "" })}
                >
                  <option value="">{t("first.noPeriod")}</option>
                  {MOMENTS.map((m) => (
                    <option key={m} value={m}>
                      {t(`source.period.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                {t("source.rhythm.timeOpt")}
                <input type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
              </label>
            </div>
          </details>
        ) : (
          <>
            <div className={styles.field}>
              <span id={`${fieldId}-days`}>{t("first.days")}</span>
              <div className={styles.days} role="group" aria-labelledby={`${fieldId}-days`}>
                {week.map((day) => (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={draft.days.includes(day)}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day],
                      })
                    }
                  >
                    {t(`calendar.weekdayShort.${day}`)}
                  </button>
                ))}
              </div>
              <button
                className={`eut-btn-outline ${styles.allDays}`}
                type="button"
                aria-pressed={draft.days.length === 7}
                onClick={() => setDraft({ ...draft, days: draft.days.length === 7 ? [] : week })}
              >
                {t("source.rhythm.everyDay")}
              </button>
            </div>
            <details>
              <summary>{t("first.optionalTime")}</summary>
              <div className={styles.options}>
                <label className={styles.field}>
                  {t("source.rhythm.momentOpt")}
                  <select
                    value={draft.moment}
                    onChange={(e) => setDraft({ ...draft, moment: e.target.value as Moment | "" })}
                  >
                    <option value="">{t("first.noPeriod")}</option>
                    {MOMENTS.map((m) => (
                      <option key={m} value={m}>
                        {t(`source.period.${m}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  {t("source.rhythm.timeOpt")}
                  <input
                    type="time"
                    value={draft.time}
                    onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                  />
                </label>
              </div>
            </details>
          </>
        )}
        <div className={styles.actions}>
          <button className="eut-btn-solid" type="submit" disabled={!draft.title.trim() || !draft.days.length}>
            {pending ? t("common.saving") : (submitLabel ?? t("first.createHabit"))}
          </button>
          {!initiallyOpen && (
            <button
              className="eut-btn-outline"
              type="button"
              onClick={() => {
                void reset()
                  .then(() => setOpen(false))
                  .catch(() => setFailed(true));
              }}
            >
              {t("common.cancel")}
            </button>
          )}
        </div>
      </fieldset>
      {draftError && (
        <div role="alert">
          <p>{t("ob3.draftError")}</p>
          {!ready && (
            <button type="button" onClick={() => window.location.reload()}>
              {t("common.retry")}
            </button>
          )}
        </div>
      )}
      {!ready && <p role="status">{t("common.loading")}</p>}
      {failed && <p role="alert">{t("first.saveError")}</p>}
    </form>
  );
}
