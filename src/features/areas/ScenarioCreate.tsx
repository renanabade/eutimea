// src/features/areas/ScenarioCreate.tsx: CREATE a new routine (name + where it starts from).
//
// It has lived in Settings, not at the top of Areas, since 2026-09-08. There the "+ New routine" stayed permanently
// above the page's own title, next to a "Routine" label and a "Routine 1" pill that led nowhere: for most accounts,
// which have a single routine, it was a whole concept asking for attention before there was a reason. It was the
// last creation visible in this screen's common use.
//
// The resulting split: SWITCHING routine is common use and stays in Areas (only when there is more than one);
// RENAME and DELETE stay in the active routine's "⋯", where object management always lived; CREATE is rare and
// lives here. No new i18n key: the six languages already said all of this.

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
    // in-flow on purpose (one field is a gesture, not a task), but born AT THE FOLD: if the page is scrolled, an
    // off-screen form + autoFocus would mean typing in the dark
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
