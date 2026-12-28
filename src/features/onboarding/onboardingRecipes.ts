// src/features/onboarding/onboardingRecipes.ts: what onboarding actually BUILDS.
//
// Each choice becomes real structure through the same app operations (Area, gallery template, Rhythm, Tasks).
// Titles are the person's DATA from the moment they are written (CONTRACTS §8): they are born in their language and
// never go through t() afterwards. That is why they live here and not in translation keys.

import type { Locale, SourceType } from "@shared/types";
import type { Moment } from "@shared/engines";

export type LifeAreaId = "shopping" | "studies" | "health" | "reading" | "work";
export type ToolRecipe = { id: string; type: SourceType; template?: string; config?: Record<string, unknown> };
/** `makesArea: false` = just the tool, standalone (the person can put it in an Area later, if they want). */
export type LifeArea = { id: LifeAreaId; makesArea: boolean; tools: ToolRecipe[]; presets: string[] };

// Few choices, each with what really gets created. Global tools (Today, Calendar, Tasks, Notebook) exist for
// everyone and are not listed here.
export const LIFE_AREAS: LifeArea[] = [
  {
    id: "shopping",
    makesArea: false,
    tools: [{ id: "compras", type: "shopping", template: "shopping-list" }],
    presets: ["cook"],
  },
  {
    id: "studies",
    makesArea: true,
    tools: [{ id: "estudos", type: "planner", template: "study-plan" }],
    presets: ["study", "review"],
  },
  {
    id: "health",
    makesArea: true,
    tools: [{ id: "treino", type: "workout", config: { setup: "pending" } }],
    presets: ["workout", "walk", "meditate"],
  },
  {
    id: "reading",
    makesArea: true,
    tools: [{ id: "leituras", type: "reading_list", template: "reading-simple" }],
    presets: ["read"],
  },
  { id: "work", makesArea: true, tools: [], presets: ["plan", "inbox"] },
];

const AREA_NAME: Record<Locale, Record<LifeAreaId, string>> = {
  pt: { shopping: "Compras", studies: "Estudos", health: "Saúde", reading: "Leitura", work: "Trabalho" },
  en: { shopping: "Shopping", studies: "Studies", health: "Health", reading: "Reading", work: "Work" },
  es: { shopping: "Compras", studies: "Estudios", health: "Salud", reading: "Lectura", work: "Trabajo" },
  fr: { shopping: "Courses", studies: "Études", health: "Santé", reading: "Lecture", work: "Travail" },
  it: { shopping: "Spesa", studies: "Studio", health: "Salute", reading: "Lettura", work: "Lavoro" },
  de: { shopping: "Einkauf", studies: "Studium", health: "Gesundheit", reading: "Lesen", work: "Arbeit" },
};
const TOOL_NAME: Record<Locale, Record<string, string>> = {
  pt: { compras: "Compras", estudos: "Plano de estudos", treino: "Treino", leituras: "Leituras" },
  en: { compras: "Shopping", estudos: "Study plan", treino: "Workout", leituras: "Reading list" },
  es: { compras: "Compras", estudos: "Plan de estudios", treino: "Entrenamiento", leituras: "Lecturas" },
  fr: { compras: "Courses", estudos: "Plan d’études", treino: "Entraînement", leituras: "Lectures" },
  it: { compras: "Spesa", estudos: "Piano di studio", treino: "Allenamento", leituras: "Letture" },
  de: { compras: "Einkauf", estudos: "Lernplan", treino: "Training", leituras: "Leseliste" },
};
// The Routine (`cycle` engine) is generic: a cycle of weeks the person names. Home is ONE of the applications,
// never the definition. Each choice becomes its own Routine, inside the matching Area when that Area was also
// chosen.
export type RoutineFlavor = { id: string; area: LifeAreaId | null };
export const ROUTINE_FLAVORS: RoutineFlavor[] = [
  { id: "home", area: null },
  { id: "selfcare", area: "health" },
  { id: "pets", area: null },
  { id: "plants", area: null },
];
const ROUTINE_NAME: Record<Locale, Record<string, string>> = {
  pt: { home: "Rotina da casa", selfcare: "Autocuidado", pets: "Cuidados com o pet", plants: "Plantas" },
  en: { home: "Home routine", selfcare: "Self-care", pets: "Pet care", plants: "Plants" },
  es: { home: "Rutina de casa", selfcare: "Autocuidado", pets: "Cuidado de la mascota", plants: "Plantas" },
  fr: { home: "Routine de la maison", selfcare: "Prendre soin de soi", pets: "Soins de l’animal", plants: "Plantes" },
  it: { home: "Routine di casa", selfcare: "Cura di sé", pets: "Cura dell’animale", plants: "Piante" },
  de: { home: "Haushaltsroutine", selfcare: "Selbstfürsorge", pets: "Haustierpflege", plants: "Pflanzen" },
};
export const routineName = (lang: Locale, id: string) => ROUTINE_NAME[lang][id];

export const RHYTHM_TITLE: Record<Locale, string> = {
  pt: "Ritmo semanal",
  en: "Weekly rhythm",
  es: "Ritmo semanal",
  fr: "Rythme hebdomadaire",
  it: "Ritmo settimanale",
  de: "Wochenrhythmus",
};

export type Preset = { id: string; dow: number[]; moment: Moment | null };
const EVERY = [0, 1, 2, 3, 4, 5, 6],
  WEEKDAYS = [1, 2, 3, 4, 5];
export const PRESETS: Preset[] = [
  { id: "workout", dow: [1, 3, 5], moment: "manha" },
  { id: "walk", dow: [2, 4, 6], moment: "manha" },
  { id: "meditate", dow: EVERY, moment: "manha" },
  { id: "read", dow: EVERY, moment: "noite" },
  { id: "study", dow: WEEKDAYS, moment: "tarde" },
  { id: "review", dow: [6], moment: "manha" },
  { id: "plan", dow: [0], moment: "noite" },
  { id: "inbox", dow: WEEKDAYS, moment: "manha" },
  { id: "clean", dow: [6], moment: "manha" },
  { id: "cook", dow: [0], moment: "tarde" },
  { id: "family", dow: [0], moment: "tarde" },
  { id: "water", dow: EVERY, moment: null },
];
const PRESET_TITLE: Record<Locale, Record<string, string>> = {
  pt: {
    workout: "Treinar",
    walk: "Caminhar",
    meditate: "Meditar",
    read: "Ler 20 minutos",
    study: "Estudar",
    review: "Revisar a matéria da semana",
    plan: "Planejar a semana",
    inbox: "Organizar a caixa de entrada",
    clean: "Faxina",
    cook: "Cozinhar para a semana",
    family: "Ligar para a família",
    water: "Beber água",
  },
  en: {
    workout: "Work out",
    walk: "Go for a walk",
    meditate: "Meditate",
    read: "Read for 20 minutes",
    study: "Study",
    review: "Review the week's material",
    plan: "Plan the week",
    inbox: "Clear the inbox",
    clean: "Clean the house",
    cook: "Meal prep",
    family: "Call family",
    water: "Drink water",
  },
  es: {
    workout: "Entrenar",
    walk: "Caminar",
    meditate: "Meditar",
    read: "Leer 20 minutos",
    study: "Estudiar",
    review: "Repasar la materia de la semana",
    plan: "Planificar la semana",
    inbox: "Ordenar la bandeja de entrada",
    clean: "Limpieza",
    cook: "Cocinar para la semana",
    family: "Llamar a la familia",
    water: "Beber agua",
  },
  fr: {
    workout: "Faire du sport",
    walk: "Marcher",
    meditate: "Méditer",
    read: "Lire 20 minutes",
    study: "Étudier",
    review: "Réviser la semaine",
    plan: "Planifier la semaine",
    inbox: "Trier la boîte de réception",
    clean: "Ménage",
    cook: "Cuisiner pour la semaine",
    family: "Appeler la famille",
    water: "Boire de l’eau",
  },
  it: {
    workout: "Allenarsi",
    walk: "Camminare",
    meditate: "Meditare",
    read: "Leggere 20 minuti",
    study: "Studiare",
    review: "Ripassare la settimana",
    plan: "Pianificare la settimana",
    inbox: "Sistemare la posta",
    clean: "Pulizie",
    cook: "Cucinare per la settimana",
    family: "Chiamare la famiglia",
    water: "Bere acqua",
  },
  de: {
    workout: "Training",
    walk: "Spazieren gehen",
    meditate: "Meditieren",
    read: "20 Minuten lesen",
    study: "Lernen",
    review: "Stoff der Woche wiederholen",
    plan: "Woche planen",
    inbox: "Posteingang aufräumen",
    clean: "Putzen",
    cook: "Für die Woche kochen",
    family: "Familie anrufen",
    water: "Wasser trinken",
  },
};

export const localeOf = (language: string | undefined): Locale => {
  const base = (language ?? "en").slice(0, 2).toLowerCase();
  return base in RHYTHM_TITLE ? (base as Locale) : "en";
};
export const areaName = (lang: Locale, id: LifeAreaId) => AREA_NAME[lang][id];
export const toolName = (lang: Locale, id: string) => TOOL_NAME[lang][id];
export const presetTitle = (lang: Locale, id: string) => PRESET_TITLE[lang][id];

/** Suggestions in the order of what the person chose to organize; the rest comes after. */
export function orderedPresets(areas: readonly LifeAreaId[]): Preset[] {
  const first = LIFE_AREAS.filter((a) => areas.includes(a.id)).flatMap((a) => a.presets);
  return [...PRESETS].sort(
    (a, b) => (first.includes(a.id) ? first.indexOf(a.id) : 99) - (first.includes(b.id) ? first.indexOf(b.id) : 99),
  );
}
/** "Suggest for me": two or three activities consistent with the chosen areas. */
export function suggestedPresets(areas: readonly LifeAreaId[]): Preset[] {
  const ids = LIFE_AREAS.filter((a) => areas.includes(a.id)).map((a) => a.presets[0]);
  const picked = ids.length ? ids : ["walk", "read", "plan"];
  if (!picked.includes("plan")) picked.push("plan");
  return PRESETS.filter((p) => picked.includes(p.id));
}
