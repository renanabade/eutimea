import type { RecurrenceInput } from "@shared/schemas";

type RecurrenceControls = {
  birthday: boolean;
  freq: "none" | RecurrenceInput["freq"];
  interval: number;
  byDays: number[];
  until: string;
};

export function buildRecurrenceDraft(
  { birthday, freq, interval, byDays, until }: RecurrenceControls,
  baseRule: RecurrenceInput | null = null,
): RecurrenceInput | null {
  // Metadata must not rebuild the rule and lose fields with no control in the form (count). If the person changed
  // the recurrence, keeps the explicit construction the editor already used.
  const baseDays = baseRule?.byDays ?? [];
  if (
    baseRule &&
    (birthday ||
      (freq === baseRule.freq &&
        interval === (baseRule.interval ?? 1) &&
        until === (baseRule.until ?? "") &&
        byDays.length === baseDays.length &&
        byDays.every((day, index) => day === baseDays[index])))
  )
    return baseRule;
  if (birthday) return { freq: "yearly" };
  if (freq === "none") return null;
  const rule: RecurrenceInput = { freq };
  if (interval > 1) rule.interval = interval;
  if (freq === "weekly" && byDays.length > 0) rule.byDays = byDays;
  if (until) rule.until = until;
  return rule;
}
