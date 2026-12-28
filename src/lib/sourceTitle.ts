// src/lib/sourceTitle.ts: default name of a source in the reader's language.
//
// Sources created by the app (Tasks, Calendar, Weekly Rhythm…) are born with the default name in the language of
// the moment and are saved that way. Whoever switches language saw "Tarefas" in an app in English. The data does
// not change (the name belongs to the person and is not renamed by label): only on display, a title that is still a
// factory default name, in any language, shows in the current language.

import type { TFunction } from "i18next";

const DEFAULT_TITLES: Readonly<Record<string, readonly string[]>> = {
  list: ["Day list", "Lista del día", "Lista del giorno", "Lista do dia", "Liste du jour", "Tagesliste"],
  rhythm: [
    "Rhythm",
    "Rhythmus",
    "Ritmo",
    "Ritmo semanal",
    "Ritmo settimanale",
    "Rythme",
    "Rythme hebdomadaire",
    "Weekly Rhythm",
    "Weekly rhythm",
    "Wochenrhythmus",
    "Wöchentlicher Rhythmus",
  ],
  reading_list: ["Lectura", "Lecture", "Leitura", "Lesen", "Lettura", "Reading"],
  picker: ["Draw", "Los", "Sorteggio", "Sorteio", "Sorteo", "Tirage"],
  note: ["Nota", "Note", "Notiz"],
  calendar: ["Calendar", "Calendario", "Calendrier", "Calendário", "Kalender"],
  tasks: ["Attività", "Aufgaben", "Tareas", "Tarefas", "Tasks", "Tâches"],
  cycle: ["Rotina", "Routine", "Rutina"],
  planner: ["Estudios", "Estudos", "Lernen", "Studies", "Studio", "Études"],
  timetable: ["Grade", "Grille", "Horario", "Orario", "Schedule", "Zeitplan"],
  shopping: ["Compras", "Courses", "Einkäufe", "Groceries", "Mercado", "Shopping", "Spesa"],
  workout: ["Allenamento", "Entraînement", "Entrenamiento", "Training", "Treino"],
};

/** The title to show: the person's, or the translated default name when they have not changed it. */
export function displaySourceTitle(source: { type: string; title: string }, t: TFunction): string {
  const known = DEFAULT_TITLES[source.type];
  const title = source.title.trim();
  if (source.type === "rhythm" && !title) return t("source.type.rhythm");
  if (!known?.includes(title)) return source.title;
  return source.type === "calendar" ? t("calendar.defaultTitle") : t(`source.type.${source.type}`);
}
