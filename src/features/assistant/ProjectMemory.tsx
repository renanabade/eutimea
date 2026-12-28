import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { useAssistantStatus } from "@/lib/assistant";
import type { AssistantProjectContext } from "@shared/assistant";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import styles from "./ProjectMemory.module.css";
export function ProjectMemory({ areaId }: { areaId: string }) {
  const { t } = useTranslation(),
    status = useAssistantStatus();
  const data = useQuery({
    queryKey: ["assistant-project", areaId],
    enabled: status.data?.durable === true,
    queryFn: () => api.get<{ projects: AssistantProjectContext[] }>("/assistant/projects?area_id=" + areaId),
  });
  const memory = data.data?.projects[0];
  const [goal, setGoal] = useState(""),
    [decisions, setDecisions] = useState(""),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const [constraints, setConstraints] = useState(""),
    [stages, setStages] = useState("");
  useEffect(() => {
    setGoal(memory?.goal ?? "");
    setDecisions(memory?.decisions.join("\n") ?? "");
    setConstraints(memory?.constraints.join("\n") ?? "");
    setStages(memory?.stages.join("\n") ?? "");
  }, [memory]);
  if (!status.data?.durable) return null;
  const save = async (remove = false) => {
    setBusy(true);
    setError(false);
    try {
      if (remove && memory) await api.del("/assistant/projects/" + memory.id);
      else
        await api.put("/assistant/projects", {
          area_id: areaId,
          revision: memory?.revision ?? 0,
          goal,
          decisions: decisions.split("\n").filter(Boolean),
          constraints: constraints.split("\n").filter(Boolean),
          stages: stages.split("\n").filter(Boolean),
          resources: memory?.resources ?? [],
        });
      await data.refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className={styles.memory}>
      <summary>{t("assistant.run.memory")}</summary>
      <div className={styles.body}>
        <label className={styles.field}>
          {t("assistant.run.goal")}
          <textarea value={goal} onChange={(e) => setGoal(e.target.value)} />
        </label>
        <label className={styles.field}>
          {t("assistant.run.decisions")}
          <textarea value={decisions} onChange={(e) => setDecisions(e.target.value)} />
        </label>
        <label className={styles.field}>
          {t("assistant.run.constraints")}
          <textarea value={constraints} onChange={(e) => setConstraints(e.target.value)} />
        </label>
        <label className={styles.field}>
          {t("assistant.run.stages")}
          <textarea value={stages} onChange={(e) => setStages(e.target.value)} />
        </label>
        {error && (
          <p className={styles.error} role="alert">
            {t("assistant.run.error")}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" className="eut-btn-solid" disabled={busy} onClick={() => void save()}>
            {t("assistant.run.save")}
          </button>
          {memory && <ConfirmDelete label={t("assistant.run.delete")} onConfirm={() => void save(true)} />}
        </div>
      </div>
    </details>
  );
}
