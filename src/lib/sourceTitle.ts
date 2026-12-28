// src/lib/sourceTitle.ts — nome padrão de uma fonte no idioma de quem lê.
//
// Fontes criadas pelo app (Tarefas, Calendário, Ritmo semanal…) nascem com o nome padrão no idioma
// do momento e ficam gravadas assim. Quem troca de idioma via "Tarefas" num app em inglês. O dado
// não muda (o nome é da pessoa e não se renomeia por rótulo): só na exibição, um título que ainda é
// um nome padrão de fábrica, em qualquer idioma, aparece no idioma atual.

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

/** O título para mostrar: o da pessoa, ou o nome padrão traduzido quando ela não o mudou. */
export function displaySourceTitle(source: { type: string; title: string }, t: TFunction): string {
  const known = DEFAULT_TITLES[source.type];
  const title = source.title.trim();
  if (source.type === "rhythm" && !title) return t("source.type.rhythm");
  if (!known?.includes(title)) return source.title;
  return source.type === "calendar" ? t("calendar.defaultTitle") : t(`source.type.${source.type}`);
}
