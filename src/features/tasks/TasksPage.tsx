import { FirstActionGuide } from "@/features/onboarding/FirstActionGuide";
// src/features/tasks/TasksPage.tsx — rota /tasks. Acha-ou-cria a fonte `tasks` PRIMÁRIA e mostra
// o board em página cheia; a porta mobile é "A fazer" em Áreas. Fontes `tasks` extras continuam
// vivendo em Áreas e abrem via /source/$id — são quadros distintos, sem chrome duplo.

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

  // a aba /tasks é o quadro PRÓPRIO da rotina ATIVA — um quadro compartilhado comigo abre pela
  // página da fonte, e o quadro de OUTRA rotina não é este (./primary.ts conta a história).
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
      {/* topo com Compartilhar (#6): a to-do canônica agora se compartilha daqui — antes o botão só
          existia na página de fonte, dando a impressão de "só Casa". `tasks` já é compartilhável. */}
      <div className="tasks-page-topbar">
        <div className="tasks-page-heading">
          <h1 className="tasks-page-title eut-type-page-title">{displaySourceTitle(taskSource, t)}</h1>
        </div>
        {/* Ações da TELA moram no cabeçalho, em pílula (REGRAS_DE_TELA §2). O sorteio é ação de
            tela e vivia lá embaixo, no meio dos FILTROS — misturava dois papéis e, pior, comia a
            largura da barra de controle: a faixa de seções ficava espremida em 121px mesmo numa
            tela de 1920px. O board entrega o botão aqui por portal (o slot só existe nesta rota;
            em /source/$id o board segue com o botão na barra, onde não há cabeçalho próprio). */}
        <div className="tasks-page-meta">
          <div className="tasks-hdr-actions">
            <div id="tasks-hdr-draw" />
            <button
              type="button"
              className={`tasks-foot-btn tasks-header-action${shareOpen ? " active" : ""}`}
              aria-pressed={shareOpen}
              onClick={() => setShareOpen((v) => !v)}
            >
              {t("share.share")}
            </button>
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
