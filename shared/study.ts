// shared/study.ts — vocabulário estrutural opcional da fonte Estudos.
// O motor continua trabalhando com `disciplines`/`payload.discipline` por compatibilidade;
// estes modos só dizem como a pessoa nomeia essa unidade na interface e qual contexto de período
// quer deixar visível. Texto personalizado é dado do usuário, nunca uma chave de tradução.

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

/** Lê a configuração nova sem quebrar fontes criadas antes dela. */
export function readStudyPreferences(config: Record<string, unknown>): StudyPreferences {
  return {
    unitMode: enumOf(config.study_unit, STUDY_UNIT_MODES, DEFAULT_STUDY_PREFERENCES.unitMode),
    unitCustom: cleanCustom(config.study_unit_custom),
    periodMode: enumOf(config.study_period, STUDY_PERIOD_MODES, DEFAULT_STUDY_PREFERENCES.periodMode),
    periodCustom: cleanCustom(config.study_period_custom),
  };
}
