import { useRef } from "react";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FirstActionGuide } from "@/features/onboarding/FirstActionGuide";
import { RhythmActivityForm, type ActivityDraft } from "./RhythmActivityForm";
import { RoutineList, RoutineTitle } from "@/features/routine/RoutineList";
import { useRhythmHabitSave } from "./useRhythmHabitSave";
import sourceStyles from "./source.module.css";
import styles from "./rhythmActivity.module.css";

export function RhythmPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { sources, scenario, existing, save: saveHabit } = useRhythmHabitSave();
  const creating = useRef(false);
  const savedSource = useRef("");
  const save = async (draft: ActivityDraft) => {
    creating.current = true;
    const { receipt, sourceId } = await saveHabit(draft);
    savedSource.current = sourceId;
    return receipt;
  };
  if (existing && !creating.current)
    return <Navigate to="/source/$sourceId" params={{ sourceId: existing.id }} replace />;
  return (
    <section
      className={`${styles.page} ${sourceStyles.page} eut-source-page`}
      data-source-type="rhythm"
      data-routine-home
    >
      <RoutineTitle />
      <header className="src-header">
        <h2 className="src-title">{t("source.type.rhythm")}</h2>
      </header>
      <>
        <p className={styles.proposal}>{t("rhythm.proposal")}</p>
        <FirstActionGuide kind="rhythm" />
        {sources.isLoading ? (
          <p role="status">{t("common.loading")}</p>
        ) : sources.isError ? (
          <button type="button" onClick={() => void sources.refetch()}>
            {t("common.retry")}
          </button>
        ) : (
          <RhythmActivityForm
            remote
            everyDay
            draftId={`rhythm-activity-${scenario ?? "default"}`}
            initiallyOpen
            suggestions={t("rhythm.suggestions").split("|").filter(Boolean)}
            onAdd={save}
            onSaved={() => {
              void navigate({ to: "/source/$sourceId", params: { sourceId: savedSource.current }, replace: true });
            }}
          />
        )}
        <RoutineList />
      </>
    </section>
  );
}
