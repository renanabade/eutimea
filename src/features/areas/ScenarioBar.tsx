// src/features/areas/ScenarioBar.tsx: the ROUTINES selector (routine profiles), in the Areas header. Calm and
// discreet: with ONE routine (no extras) it only appears in Edit mode (to create the 2nd). With 2+ routines, it
// shows chips to switch. Create/rename/delete live behind Edit. Switching is a lens: no source moves; Today
// re-renders filtered.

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

/**
 * Moves a source between ROUTINES (in the source's "⋯"): compact select Routine 1 + extras. Only appears when there
 * is an extra routine; global (calendar/note) and shared sources do not move (they are global). `labeled` wraps it
 * in a labeled menu row (the ⋯ panel has two selects; without a label they become two anonymous dropdowns).
 */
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

  // titles of the SHARED sources (I am the owner) that go out of sight when switching routines: the guest still
  // sees them normally (the database state is the same for both, only visibility differs). The only case where
  // someone may think they really lost data: warn, calmly.
  const [justHidden, setJustHidden] = useState<string[] | null>(null);

  const list = scenarios ?? [];
  // THE BAR ONLY EXISTS WHEN THERE IS SOMETHING TO SWITCH (2026-09-08). It was "always visible at the top of Areas"
  // (Direction A), and for most accounts, which have only one routine, that meant a "Routine" label, a "Routine 1"
  // pill that leads nowhere and a permanent "+ New routine", all ABOVE the page's own title. A whole concept asking
  // for attention before there was a reason, with creation visible in common use. Creating moved (Settings,
  // ScenarioCreate); switching is common use and stays here, from the second routine on. Rename/delete stay in the
  // active routine's "⋯", where object management lives.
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
        {/* Routine 1 = the implicit base (active null) */}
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
      {/* "switching the routine switches the whole day": teaching label, disappears once you have learned */}
      {!learned && <p className="eut-scen-note">{t("scenario.switch")}</p>}

      {/* shared source left the active routine: the guest still sees it normally; just warn, without alarm
         (information, not an error). Disappears on dismiss or on the next switch. */}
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
