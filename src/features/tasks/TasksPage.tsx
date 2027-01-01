import { FirstActionGuide } from "@/features/onboarding/FirstActionGuide";
// src/features/tasks/TasksPage.tsx: /tasks route. Finds or creates the PRIMARY `tasks` source and shows the
// full-page board; the mobile door is "To do" in Areas. Extra `tasks` sources keep living in Areas and open via
// /source/$id: they are distinct boards, without double chrome.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useCreateSource } from "@/lib/sources";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { useActiveScenario } from "@/lib/scenarios";
import { SharePanel } from "@/features/source/SharePanel";
import { TasksBoard } from "./TasksBoard";
import { primaryTaskSource } from "./primary";
import { PRINCIPAL_TASK_SECTION_ID } from "./principalSection";
import styles from "./tasks.module.css";

export function TasksPage() {
  const { t } = useTranslation();
  const sources = useSources();
  const createSource = useCreateSource();
  const activeScenario = useActiveScenario();
  const creating = useRef(false);
  const [shareOpen, setShareOpen] = useState(false);

  // the /tasks tab is the ACTIVE routine's OWN board: a board shared with me opens through the source page, and
  // ANOTHER routine's board is not this one (./primary.ts tells the story).
  const taskSource = primaryTaskSource(sources.data, activeScenario);

  useEffect(() => {
    if (sources.isLoading || taskSource || creating.current || createSource.isError || sources.isError) return;
    creating.current = true;
    createSource.mutate(
      {
        type: "tasks",
        title: t("tasks.defaultTitle"),
        category_ids: [],
        config: { sections: [{ id: PRINCIPAL_TASK_SECTION_ID, label: t("tasks.principalSection") }] },
      },
      {
        onSettled: () => {
          creating.current = false;
        },
      },
    );
  }, [sources.isLoading, taskSource, createSource, t]);

  if (sources.isLoading || !taskSource) {
    return (
      <div className={`${styles.page} tasks-page`}>
        {createSource.isError || sources.isError ? (
          <div role="alert">
            <p>{t("first.saveError")}</p>
            <button
              type="button"
              onClick={() => {
                createSource.reset();
                void sources.refetch();
              }}
            >
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p className="tasks-page-loading">{t("common.loading")}</p>
        )}
      </div>
    );
  }

  return (
    <div className={`${styles.page} tasks-page`} data-empty={taskSource.items.length === 0 ? "1" : undefined}>
      {/* top with Share (#6): the canonical to-do is now shared from here: before, the button only existed on the
         source page, giving the impression of "only Home". `tasks` is already shareable. */}
      <div className="tasks-page-topbar">
        <div className="tasks-page-heading">
          <h1 className="tasks-page-title eut-type-page-title">{displaySourceTitle(taskSource, t)}</h1>
        </div>
        {/* SCREEN actions live in the header, as pills (REGRAS_DE_TELA §2). The Picker is a screen action and
           lived down there, among the FILTERS: it mixed two roles and, worse, ate the width of the control bar:
           the section strip was squeezed into 121px even on a 1920px screen. The board delivers the button here
           through a portal (the slot only exists on this route; in /source/$id the board keeps the button in the
           bar, where there is no own header). */}
        <div className="tasks-page-meta">
          <div className="tasks-hdr-actions">
            <div id="tasks-hdr-draw" />
            {(taskSource.items.length > 0 || shareOpen) && (
              <button
                type="button"
                className={`tasks-foot-btn tasks-header-action${shareOpen ? " active" : ""}`}
                aria-pressed={shareOpen}
                onClick={() => setShareOpen((v) => !v)}
              >
                {t("share.share")}
              </button>
            )}
          </div>
        </div>
      </div>
      {shareOpen && <SharePanel source={taskSource} onLeave={() => setShareOpen(false)} />}
      {taskSource.items.length === 0 && <p className="tasks-page-proposal">{t("tasks.proposal")}</p>}
      <FirstActionGuide kind="task" />
      <TasksBoard source={taskSource} />
    </div>
  );
}
