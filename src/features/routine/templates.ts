// src/features/routine/templates.ts: ready starting points for a routine. A template creates the right tool already
// configured; the Home ones also suggest tasks, and only what the person ticks is created. Titles come from i18n
// (`routine.tpl.<id>.items`, separated by "|", same order as `cadence`) and are stored verbatim as user data.
import type { SourceType } from "@shared/types";

export interface Cadence {
  /** Same keys the `cycle` engine reads: diaria, semanal, quinzenal, mensal. */
  freq: "diaria" | "semanal" | "quinzenal" | "mensal";
  dow: number[];
}

export interface RoutineTemplate {
  id: "home" | "care" | "pets" | "workout" | "college";
  type: SourceType;
  color: string;
  config: Record<string, unknown>;
  cadence: Cadence[];
}

const daily: Cadence = { freq: "diaria", dow: [] };
const weekly = (...dow: number[]): Cadence => ({ freq: "semanal", dow });
const every2 = (day: number): Cadence => ({ freq: "quinzenal", dow: [day] });
const every4 = (day: number): Cadence => ({ freq: "mensal", dow: [day] });

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    id: "home",
    type: "cycle",
    color: "var(--cat-2)",
    config: { cycle_weeks: 4, flavor: "casa" },
    cadence: [daily, weekly(1, 4), weekly(3), weekly(6), every2(6), every4(6)],
  },
  {
    id: "care",
    type: "cycle",
    color: "var(--cat-4)",
    config: { cycle_weeks: 4, flavor: "autocuidado" },
    cadence: [daily, daily, weekly(1, 4), weekly(0), every2(0)],
  },
  {
    id: "pets",
    type: "cycle",
    color: "var(--cat-3)",
    config: { cycle_weeks: 4, flavor: "pets" },
    cadence: [daily, daily, daily, weekly(0), every2(6)],
  },
  // The page asks how the person trains (gym split, running…), so there is nothing to tick here.
  { id: "workout", type: "workout", color: "var(--cat-1)", config: { setup: "pending" }, cadence: [] },
  { id: "college", type: "planner", color: "var(--cat-5)", config: { disciplines: [] }, cadence: [] },
];
