// src/features/areas/ScenarioBar.tsx — o seletor de ROTINAS (perfis de rotina), no cabeçalho de Áreas.
// Calmo e discreto: com UMA rotina (nenhuma extra) só aparece no modo Editar (pra criar a 2ª). Com
// 2+ rotinas, mostra as chips pra trocar. Criar/renomear/apagar vivem atrás do Editar. Trocar é uma
// lente — nada de fonte se move; o Hoje re-renderiza filtrado.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { ObjectMenu } from "@/components/ObjectMenu";
import { Select } from "@/components/Select";
import { useSources, useUpdateSource, type SourceWithItems } from "@/lib/sources";
import { GLOBAL_SCENARIO_TYPES } from "@shared/types";
import {
  useScenarios,
  useActiveScenario,
  useSetActiveScenario,
  useRenameScenario,
  useDeleteScenario,
} from "@/lib/scenarios";

/** Move uma fonte entre ROTINAS (no "⋯" da fonte): select compacto Rotina 1 + extras. Só aparece
 *  quando há rotina extra; globais (calendar/note) e compartilhadas não movem (são globais).
 *  `labeled` embrulha numa linha de menu com rótulo (o painel do ⋯ tem dois selects — sem
 *  rótulo eles viram dois dropdowns anônimos). */
export function RoutineMover({ source, labeled = false }: { source: SourceWithItems; labeled?: boolean }) {
  const { t } = useTranslation();
  const { data: scenarios } = useScenarios();
  const updateSource = useUpdateSource();
  if (!scenarios || scenarios.length === 0) return null;
  if ((GLOBAL_SCENARIO_TYPES as string[]).includes(source.type) || source.shared_role === "member") return null;
  const select = (
    <Select
      className={labeled ? undefined : "eut-scen-move"}
      ariaLabel={t("scenario.label")}
      value={source.scenario_id ?? ""}
      options={[{ value: "", label: t("scenario.base") }, ...scenarios.map((s) => ({ value: s.id, label: s.name }))]}
      onChange={(v) => updateSource.mutate({ id: source.id, scenario_id: v || null })}
    />
  );
  if (!labeled) return select;
  return (
    <div className="eut-omenu-row">
      <span className="eut-omenu-rowlabel">{t("scenario.label")}</span>
      {select}
    </div>
  );
}

export function ScenarioBar({ learned = false }: { learned?: boolean }) {
  const { t } = useTranslation();
  const { data: scenarios } = useScenarios();
  const active = useActiveScenario();
  const setActive = useSetActiveScenario();
  const renameScenario = useRenameScenario();
  const deleteScenario = useDeleteScenario();
  const { data: sources } = useSources();

  // títulos das fontes COMPARTILHADAS (eu sou dono) que saem de vista ao trocar de rotina — o
  // convidado continua vendo normalmente (o estado no banco é igual pros dois, só a visibilidade
  // diverge). Único caso onde alguém pode achar que perdeu dado de verdade — avisa, calmo.
  const [justHidden, setJustHidden] = useState<string[] | null>(null);

  const list = scenarios ?? [];
  // A BARRA SÓ EXISTE QUANDO HÁ O QUE TROCAR (2026-09-08). Ela era "sempre visível no topo de
  // Áreas" (Direção A), e para a maioria das contas — que tem uma rotina só — isso significava um
  // rótulo "Rotina", uma pastilha "Rotina 1" que não leva a lugar nenhum e um "+ Nova rotina"
  // permanente, tudo ACIMA do próprio título da página. Um conceito inteiro pedindo atenção antes
  // de existir motivo, com criação visível no uso comum.
  // Criar mudou de casa (Ajustes, ScenarioCreate); trocar é uso comum e fica aqui, a partir da
  // segunda rotina. Renomear/apagar seguem no "⋯" da rotina ativa, onde a gestão do objeto mora.
  if (list.length === 0) return null;

  const switchTo = (target: string | null) => {
    if (active === target) return;
    const droppedShared = (sources ?? [])
      .filter((s) => s.shared_role === "owner")
      .filter((s) => !(GLOBAL_SCENARIO_TYPES as string[]).includes(s.type))
      .filter((s) => (s.scenario_id ?? null) === (active ?? null))
      .filter((s) => (s.scenario_id ?? null) !== (target ?? null))
      .map((s) => s.title);
    setActive.mutate(target);
    setJustHidden(droppedShared.length ? droppedShared : null);
  };

  return (
    <div className="eut-scen">
      <span className="eut-scen-label">{t("scenario.label")}</span>
      <div className="eut-scen-chips">
        {/* Rotina 1 = a base implícita (active null) */}
        <button
          type="button"
          className="eut-scen-chip"
          data-active={active === null ? "1" : "0"}
          onClick={() => switchTo(null)}
        >
          {t("scenario.base")}
        </button>
        {list.map((s) => (
          <span key={s.id} className="eut-scen-chipwrap">
            <button
              type="button"
              className="eut-scen-chip"
              data-active={active === s.id ? "1" : "0"}
              onClick={() => switchTo(s.id)}
            >
              {s.name}
            </button>
            {active === s.id && (
              <ObjectMenu
                ariaLabel={`${t("areas.options")} · ${s.name}`}
                renameValue={s.name}
                onRename={(next) => renameScenario.mutate({ id: s.id, name: next })}
              >
                {(close) => (
                  <ConfirmDelete
                    wrapClassName="eut-omenu-del"
                    label={t("scenario.delete")}
                    triggerLabel={t("scenario.delete")}
                    question={t("scenario.deleteConfirm")}
                    confirmLabel={t("scenario.delete")}
                    onConfirm={() => {
                      deleteScenario.mutate(s.id);
                      close();
                    }}
                  />
                )}
              </ObjectMenu>
            )}
          </span>
        ))}
      </div>
      {/* "trocar a rotina troca o dia inteiro" — etiqueta de ensino: some quando você já aprendeu */}
      {!learned && <p className="eut-scen-note">{t("scenario.switch")}</p>}

      {/* fonte compartilhada saiu da rotina ativa: o convidado continua vendo normal — só avisa,
          sem alarme (informação, não erro). Some ao dispensar ou na próxima troca. */}
      {justHidden && justHidden.length > 0 && (
        <div className="eut-scen-sharedgone" role="note">
          <p className="eut-scen-sharedgone-text">
            {justHidden.length === 1
              ? t("scenario.sharedGoneOne", { name: justHidden[0] })
              : t("scenario.sharedGoneMany", { names: justHidden.join(" · ") })}
          </p>
          <button type="button" className="eut-scen-sharedgone-dismiss" onClick={() => setJustHidden(null)}>
            {t("hint.dismiss")}
          </button>
        </div>
      )}
    </div>
  );
}
