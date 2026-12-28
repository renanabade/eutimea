import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { SourceIcon } from "@/components/SourceIcon";
import type { DiscoveryStart } from "@/features/discovery/catalog";
import { chooseFirstAction } from "@/lib/firstAction";
import { RhythmActivityForm } from "@/features/source/RhythmActivityForm";
import { useRhythmHabitSave } from "@/features/source/useRhythmHabitSave";
import { readJourney, saveJourney } from "./journey";
import { recordOnboardingJourney } from "./journeyMetrics";
import styles from "./firstAction.module.css";

/** Today's first step: the first habit is created right here, with every day already chosen, and
 *  it shows up in Today ready to be marked. A task or an appointment stay one tap away, and
 *  nothing is required. */
export function FirstActionChoices({
  onStart,
  onDismiss,
}: {
  onStart: (start: DiscoveryStart) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const { sources, scenario, save } = useRhythmHabitSave();
  const chooseTask = () => {
    if (user) {
      chooseFirstAction(user, "task");
      void recordOnboardingJourney(user, { event: "first_action_entered", action_kind: "task" });
    }
    onStart({ kind: "route", to: "/tasks" });
  };
  const chooseEvent = () => {
    if (user) {
      const journey = readJourney(user.id);
      if (journey && journey.state !== "completed") saveJourney(user.id, { destination: "/calendar" });
      void recordOnboardingJourney(user, { event: "first_action_entered", action_kind: "calendar_event" });
    }
    onStart({ kind: "route", to: "/calendar" });
  };
  return (
    <section className={styles.choices} aria-label={t("first.choice.rhythm")}>
      <header className={styles.choicesHead}>
        <h2 className="eut-type-object-title">{t("first.choice.rhythm")}</h2>
        <button type="button" className={styles.hide} onClick={onDismiss}>
          {t("first.hide")}
        </button>
      </header>
      <p className={styles.proposal}>{t("first.proposal")}</p>
      <div className={styles.habit}>
        {sources.isLoading ? (
          <p role="status">{t("common.loading")}</p>
        ) : (
          <RhythmActivityForm
            remote
            everyDay
            initiallyOpen
            presentation="onboarding"
            draftId={`today-first-habit-${scenario ?? "default"}`}
            suggestions={t("rhythm.suggestions").split("|").filter(Boolean)}
            onAdd={async (draft) => (await save(draft)).receipt}
            onSaved={() => {
              if (user) void recordOnboardingJourney(user, { event: "first_action_entered", action_kind: "rhythm" });
            }}
          />
        )}
      </div>
      <div className={styles.links}>
        <button type="button" onClick={chooseTask}>
          <SourceIcon type="tasks" size={20} />
          {t("first.choice.task")}
        </button>
        <button type="button" onClick={chooseEvent}>
          <SourceIcon type="calendar" size={20} />
          {t("first.choice.event")}
        </button>
      </div>
    </section>
  );
}
