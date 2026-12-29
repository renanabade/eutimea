import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isoDate } from "@shared/occurrence";
import { pausedOn, readPause } from "@shared/routinePause";
import { LocalDateInput } from "@/components/LocalDateInput";
import { displaySourceTitle } from "@/lib/sourceTitle";
import type { SourceWithItems } from "@/lib/sources";
import { addDays, dateFromIso } from "@/lib/dates";
import { formatCalendarShort } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useToday } from "@/lib/useToday";
import { usePauseRoutine } from "./usePauseRoutine";
import styles from "./routine.module.css";

/** "Paused" or "Back on 12 Jan", for the row and for the notice on the routine's page. */
export function usePauseLabel(source: SourceWithItems): string | null {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const today = useToday();
  if (!pausedOn(source, isoDate(today))) return null;
  const until = readPause(source.config)?.until;
  return until
    ? t("routine.pausedUntil", {
        date: formatCalendarShort(addDays(dateFromIso(until), 1), i18n.language, temporal),
      })
    : t("routine.paused");
}

export function PauseRoutine({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const today = useToday();
  const [open, setOpen] = useState(false);
  const [back, setBack] = useState("");
  const { setPause, pending, failed } = usePauseRoutine(source);
  const name = displaySourceTitle(source, t);
  const paused = pausedOn(source, isoDate(today));
  const tomorrow = isoDate(addDays(today, 1));
  const badDate = back !== "" && back < tomorrow;

  const run = async (pause: Parameters<typeof setPause>[0]) => {
    try {
      await setPause(pause);
      setOpen(false);
      setBack("");
    } catch {
      /* `failed` shows the message and the choice stays on screen */
    }
  };

  return (
    <div className={styles.pause}>
      {paused ? (
        <button
          type="button"
          className="eut-btn-outline"
          disabled={pending}
          aria-label={`${t("routine.resume")} · ${name}`}
          onClick={() => void run(null)}
        >
          {t("routine.resume")}
        </button>
      ) : (
        <button
          type="button"
          className="eut-btn-outline"
          aria-expanded={open}
          aria-label={`${t("routine.pause")} · ${name}`}
          onClick={() => setOpen((value) => !value)}
        >
          {t(open ? "common.cancel" : "routine.pause")}
        </button>
      )}
      {open && !paused && (
        <form
          className={styles.pauseForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || badDate) return;
            void run({ from: isoDate(today), until: back ? isoDate(addDays(dateFromIso(back), -1)) : null });
          }}
        >
          <p>{t("routine.pauseHelp")}</p>
          <label className={styles.field}>
            <span>{t("routine.backOn")}</span>
            <LocalDateInput
              className={styles.input}
              value={back}
              min={tomorrow}
              disabled={pending}
              onChange={setBack}
            />
          </label>
          <button type="submit" className="eut-btn-solid" disabled={pending || badDate}>
            {t(back ? "routine.pauseUntilDate" : "routine.pauseUntilResume")}
          </button>
        </form>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          {t("first.saveError")}
        </p>
      )}
    </div>
  );
}

/** On the routine's own page: says it is paused and offers to resume. */
export function PausedNotice({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const label = usePauseLabel(source);
  if (!label) return null;
  return (
    <aside className={styles.pausedNotice} role="status">
      <p>
        <strong>{label}</strong> {t("routine.pausedHelp")}
      </p>
      {source.shared_role !== "member" && <PauseRoutine source={source} />}
    </aside>
  );
}
