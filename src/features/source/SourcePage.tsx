import styles from "./source.module.css";
import { displaySourceTitle } from "@/lib/sourceTitle";
import "./share.css";
// SourcePage: source presentation; operations stay in the shared hooks.
import { useParams, useNavigate, Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useSources, useSetSourceToday } from "@/lib/sources";
import { useState } from "react";
import { TasksBoard } from "@/features/tasks/TasksBoard";
import { CalendarView } from "@/features/calendar/CalendarView";
import { CycleView } from "@/features/cycle/CycleView";
import { WorkoutView } from "@/features/workout/WorkoutView";
import { PausedNotice } from "@/features/routine/PauseRoutine";
import { RoutineList, RoutineTitle } from "@/features/routine/RoutineList";
import { PlannerView } from "@/features/planner/PlannerView";
import { TimetableView } from "@/features/timetable/TimetableView";
import { SHAREABLE_TYPES } from "@shared/types";
import { isRetiredSource } from "@shared/retiredTools";
import { ROUTINE_TYPES } from "@shared/routinePause";
import { SINGLETON_TYPES as SOURCE_SINGLETON_TYPES } from "@shared/templates";
import { SourceIcon } from "@/components/SourceIcon";
import { PeopleGlyph } from "@/components/PeopleGlyph";
import { ObjectMenu } from "@/components/ObjectMenu";
import { SourceLinks } from "./SourceLinks";
import { DeleteSource } from "./DeleteSource";
import { SourceEditor } from "@/features/areas/AreaManagement";
import { SharePanel, SourceCopyPanel } from "./SharePanel";
import { ListSource } from "./ListSource";
import { NoteSource } from "./NoteSource";
import { RhythmSource } from "./RhythmSource";
import { ShoppingSource } from "./ShoppingSource";
import { SharedItemAssignees } from "./SharedItemAssignees";
import { useListConnection } from "@/lib/lists";
import { useShoppingConnection } from "@/lib/shopping";
import { useRhythmConnection } from "@/lib/rhythm";
import { useCycleConnection } from "@/lib/cycle";
import { useWorkoutConnection } from "@/lib/workout";
import { ReplicaSyncStatus, type RecoverableReplicaRuntime } from "@/features/local/ReplicaRecovery";
import { AppBackButton } from "@/components/AppBackButton";
import { sourceBackFallback } from "@/lib/navigationBack";
import { useOnboardingAction } from "@/features/onboarding/actionContext";

export function SourcePage() {
  const { t } = useTranslation();
  const onboardingAction = useOnboardingAction();
  const params = useParams({ from: "/source/$sourceId" });
  const navigate = useNavigate();
  const sources = useSources();
  const setToday = useSetSourceToday();
  const [shareOpen, setShareOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [timetableOpen, setTimetableOpen] = useState(false);
  const listConnection = useListConnection();
  const shoppingConnection = useShoppingConnection();
  const rhythmConnection = useRhythmConnection();
  const cycleConnection = useCycleConnection();
  const workoutConnection = useWorkoutConnection();

  const source = sources.data?.find((s) => s.id === params.sourceId) ?? null;

  if (sources.isLoading) return null;
  if (!source) {
    return (
      <div className={`${styles.page} eut-source-page`}>
        <p className="src-stub">{t("source.empty")}</p>
      </div>
    );
  }

  const color = source.color ?? "var(--accent)";
  const recoverable = (
    {
      list: listConnection,
      shopping: shoppingConnection,
      rhythm: rhythmConnection,
      cycle: cycleConnection,
      workout: workoutConnection,
    } as const
  )[source.type as "list" | "shopping" | "rhythm" | "cycle" | "workout"];

  // NOW's pool is managed INSIDE /now (BRIEF 2026-07-07); this generic route became a dead screen with checkboxes
  // with no action: an old bookmark lands in the right place. A tool removed in the redesign
  // (shared/retiredTools.ts): an old link lands on Today.
  if (isRetiredSource(source)) return <Navigate to="/" replace />;
  if (source.type === "picker") return <Navigate to="/now" replace />;

  // Phase 2 of removing Edit (2026-07-25): no source receives editMode anymore: each one manages its own items in
  // place (✎/✕ on the row, disclosure for structural things).
  const renderBody = () => {
    switch (source.type) {
      case "list":
        return <ListSource source={source} />;
      case "tasks":
        return <TasksBoard source={source} />;
      case "rhythm":
        return <RhythmSource source={source} />;
      case "shopping":
        return <ShoppingSource source={source} />;
      case "calendar":
        return <CalendarView sourceId={source.id} />;
      case "cycle":
        return timetableOpen ? <TimetableView source={source} /> : <CycleView source={source} />;
      case "workout":
        return <WorkoutView source={source} />;
      case "planner":
        return <PlannerView source={source} />;
      case "timetable":
        return <TimetableView source={source} />;
      case "note":
        return <NoteSource key={source.id} source={source} />;
      default:
        return <p className="src-stub">{t("source.empty")}</p>;
    }
  };

  const shareable = (SHAREABLE_TYPES as string[]).includes(source.type);
  const isShared = !!source.shared_role; // owner with members ('owner') OR guest ('member')
  const guest = source.shared_role === "member";
  const canDuplicate = source.shared_role === "member" || !SOURCE_SINGLETON_TYPES.includes(source.type);
  // "in Today" toggle (0013, general test): only for the types Today mirrors (picker/note stay out)
  const mirrors = [
    "list",
    "tasks",
    "rhythm",
    "calendar",
    "shopping",
    "timetable",
    "planner",
    "cycle",
    "workout",
  ].includes(source.type);
  // The person's own Rhythm is the top of the Routine tab; the other routines come right below it.
  const routineHome = source.type === "rhythm" && !guest;
  const inToday = !source.hide_today;
  // The type only appears above the title when it says something new ("Shopping" over "Mercado", not "Workout" over
  // "Workout").
  const typeName = t(`source.type.${source.type}`);
  const typeLabel =
    typeName.trim().toLocaleLowerCase() === displaySourceTitle(source, t).trim().toLocaleLowerCase() ? "" : typeName;

  return (
    <div
      className={`${styles.page} eut-source-page`}
      data-source-type={source.type}
      data-routine-home={routineHome || undefined}
    >
      {/* The Rhythm is a navigation bar destination: there is nowhere to go back to. */}
      {source.type !== "rhythm" && (
        <AppBackButton
          fallbackTo={ROUTINE_TYPES.includes(source.type) ? "/rhythm" : sourceBackFallback(source.category_ids)}
          className="src-back"
        >
          <span className="src-back-arrow">←</span>
          {t("common.back")}
        </AppBackButton>
      )}

      {routineHome && <RoutineTitle />}
      <div className="src-header" style={{ "--c": color } as React.CSSProperties}>
        <span className="src-icon" style={{ color }}>
          <SourceIcon type={source.type} size={23} />
        </span>
        <div className="src-header-body">
          <div className="src-title" role="heading" aria-level={routineHome ? 2 : 1}>
            {displaySourceTitle(source, t)}
          </div>
          {(typeLabel || isShared) && (
            <div className="src-type">
              <span className="src-type-name">{typeLabel}</span>
              {isShared && (
                <span className="src-shared-mark eut-shared-mark" title={t("share.sharedMark")}>
                  <PeopleGlyph size={13} />
                  {t("share.sharedMark")}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="src-header-actions">
          {/* The Picker is content NAVIGATION, like the Timetable below, and it is a SCREEN action, so it lives
             in the header (REGRAS_DE_TELA §2). In the control bar it ate the width of the section strip, which
             was squeezed into 121px even on a 1920px screen. The board delivers the button into this slot
             through a portal; without a slot (no Tasks board outside these two routes) it goes back to the bar
             on its own. */}
          {source.type === "tasks" && <div id="tasks-hdr-draw" />}
          {/* Consolidation (defect #1, 390×844): "In Today"/"Share"/"Options" were pills stacking whole rows of
             chrome before any content: none of them is content, they are source state/management. As in the rest
             of the app since the end of Edit mode (2026-07-25), management lives in the single ⋯; same rule
             across the 10 types. */}
          {/* The way back from the timetable stays visible while it is open; opening it is a menu item. */}
          {source.type === "cycle" && timetableOpen && (
            <button type="button" className="src-btn" onClick={() => setTimetableOpen(false)}>
              {t("timetable.backToSource")}
            </button>
          )}
          <ObjectMenu ariaLabel={t("source.options")}>
            {(close) => (
              <>
                {/* "In Today" (general test 2026-07): you choose what mirrors into YOUR Today: also valid for a
                   shared source (does not touch the owner's Today). */}
                {mirrors && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    disabled={setToday.isPending}
                    onClick={() => {
                      setToday.mutate({ id: source.id, show: !inToday });
                      close();
                    }}
                  >
                    {inToday ? `✓ ${t("source.inToday")}` : t("source.inToday")}
                  </button>
                )}
                {source.type === "cycle" && !timetableOpen && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setTimetableOpen(true);
                      close();
                    }}
                  >
                    {t("timetable.open")}
                  </button>
                )}
                {!onboardingAction && <SourceLinks source={source} onPick={close} />}
                {shareable && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setShareOpen((v) => !v);
                      setOptionsOpen(false);
                      close();
                    }}
                  >
                    {/* FB4: once shared (there are members), the item becomes "Members" for the owner too:
                       manage/remove stops hiding behind "Share". */}
                    {isShared ? t("share.members") : t("share.share")}
                  </button>
                )}
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  onClick={() => {
                    setOptionsOpen((v) => !v);
                    setShareOpen(false);
                    close();
                  }}
                >
                  {t("source.options")}
                </button>
                {/* Manage the source (name, color, Areas, archive, delete) from inside it, with the same editor
                   as Areas: before, deleting was only possible by going there. */}
                {source.shared_role !== "member" && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setEditing(true);
                      close();
                    }}
                  >
                    {t("areas.manage.edit")}
                  </button>
                )}
                <DeleteSource
                  source={source}
                  onDeleted={() => {
                    close();
                    void navigate({ to: ROUTINE_TYPES.includes(source.type) ? "/rhythm" : "/", replace: true });
                  }}
                />
              </>
            )}
          </ObjectMenu>
        </div>
      </div>

      {recoverable && (
        <ReplicaSyncStatus
          runtime={recoverable.runtime as unknown as RecoverableReplicaRuntime | null}
          state={recoverable.state}
          name={source.title}
        />
      )}

      {shareOpen && shareable && <SharePanel source={source} onLeave={() => void navigate({ to: "/areas" })} />}
      {editing && (
        <SourceEditor
          source={source}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          onDeleted={() => {
            setEditing(false);
            void navigate({ to: "/areas", replace: true });
          }}
        />
      )}
      {optionsOpen && <SourceCopyPanel source={source} allowDuplicate={canDuplicate} />}

      <PausedNotice source={source} />
      {renderBody()}
      {routineHome && !onboardingAction && <RoutineList />}
      <SharedItemAssignees source={source} />
    </div>
  );
}
