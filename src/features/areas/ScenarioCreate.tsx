// src/features/areas/ScenarioCreate.tsx — CRIAR uma rotina nova (nome + de onde ela parte).
//
// Mora em Ajustes, e não no topo de Áreas, desde 2026-09-08. Lá o "+ Nova rotina" ficava permanente
// acima do próprio título da página, junto de um rótulo "Rotina" e de uma pastilha "Rotina 1" que
// não levava a lugar nenhum — para a maioria das contas, que tem uma rotina só, era um conceito
// inteiro pedindo atenção antes de existir motivo. Era a última criação visível
// no uso comum desta tela.
//
// A divisão que ficou: TROCAR de rotina é uso comum e continua em Áreas (só quando há mais de uma);
// RENOMEAR e APAGAR seguem no "⋯" da rotina ativa, onde a gestão do objeto sempre morou; CRIAR é
// raro e mora aqui. Nenhuma chave de i18n nova — as seis línguas já diziam tudo isto.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateScenario } from "@/lib/scenarios";
import styles from "./areas.module.css";

export function ScenarioCreate() {
  const { t } = useTranslation();
  const createScenario = useCreateScenario();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const create = (mode: "blank" | "duplicate") => {
    const n = name.trim();
    if (!n || createScenario.isPending) return;
    createScenario.mutate(
      { name: n, mode },
      {
        onSuccess: () => {
          setName("");
          setCreating(false);
        },
      },
    );
  };

  if (!creating) {
    return (
      <div className={styles.page}>
        <button type="button" className="eut-scen-new" onClick={() => setCreating(true)}>
          + {t("scenario.new")}
        </button>
      </div>
    );
  }

  return (
    // in-flow de propósito (um campo é gesto, não tarefa) — mas nasce NA DOBRA: se a página
    // estiver rolada, o form fora de vista + autoFocus seria digitar no escuro
    <div className={styles.page}>
      <div className="eut-scen-form" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>
        <input
          autoFocus
          className="eut-scen-input"
          value={name}
          placeholder={t("scenario.namePh")}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setCreating(false);
              setName("");
            }
          }}
        />
        <div className="eut-scen-modes">
          <button
            type="button"
            className="eut-scen-mode"
            disabled={!name.trim() || createScenario.isPending}
            onClick={() => create("blank")}
          >
            {t("scenario.modeBlank")}
          </button>
          <button
            type="button"
            className="eut-scen-mode"
            disabled={!name.trim() || createScenario.isPending}
            onClick={() => create("duplicate")}
          >
            {t("scenario.modeDuplicate")}
          </button>
        </div>
        {createScenario.isPending && <span className="eut-scen-busy">{t("scenario.creating")}</span>}
      </div>
    </div>
  );
}
