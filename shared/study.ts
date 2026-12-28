// shared/study.ts: optional structural vocabulary of the Studies source. The engine keeps working with
// `disciplines`/`payload.discipline` for compatibility; these modes only say how the person names that unit in the
// interface and which term context they want to keep visible. Custom text is user data, never a translation key.

export const STUDY_UNIT_MODES = ["discipline", "subject", "course", "module", "topic", "custom"] as const;
export type StudyUnitMode = (typeof STUDY_UNIT_MODES)[number];

export const STUDY_PERIOD_MODES = ["none", "semester", "term", "quarter", "year", "custom"] as const;
export type StudyPeriodMode = (typeof STUDY_PERIOD_MODES)[number];

export interface StudyPreferences {
  unitMode: StudyUnitMode;
  unitCustom: string;
  periodMode: StudyPeriodMode;
  periodCustom: string;
}
export const DEFAULT_STUDY_PREFERENCES: StudyPreferences = {
  unitMode: "discipline",
  unitCustom: "",
  periodMode: "none",
  periodCustom: "",
};

function enumOf<T extends readonly string[]>(value: unknown, values: T, fallback: T[number]): T[number] {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T[number]) : fallback;
}

function cleanCustom(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

/** Reads the new configuration without breaking sources created before it. */
export function readStudyPreferences(config: Record<string, unknown>): StudyPreferences {
  return {
    unitMode: enumOf(config.study_unit, STUDY_UNIT_MODES, DEFAULT_STUDY_PREFERENCES.unitMode),
    unitCustom: cleanCustom(config.study_unit_custom),
    periodMode: enumOf(config.study_period, STUDY_PERIOD_MODES, DEFAULT_STUDY_PREFERENCES.periodMode),
    periodCustom: cleanCustom(config.study_period_custom),
  };
}
