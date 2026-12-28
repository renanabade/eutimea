import { z } from "zod";
import { WEEKDAY_NAMES } from "../../shared/weekday";

export const weeklyBlocksSchema = z
  .object({
    source_id: z.string().min(1).max(64),
    break_minutes: z.number().int().min(0).max(120).default(0),
    days: z
      .array(
        z
          .object({
            weekday: z.enum(WEEKDAY_NAMES),
            start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
            blocks: z
              .array(
                z
                  .object({
                    name: z.string().trim().min(1).max(64),
                    duration_minutes: z.number().int().min(1).max(720),
                  })
                  .strict(),
              )
              .min(1)
              .max(12),
          })
          .strict(),
      )
      .min(1)
      .max(7),
  })
  .strict()
  .refine((input) => new Set(input.days.map((day) => day.weekday)).size === input.days.length, "duplicate_weekday")
  .refine((input) => input.days.reduce((total, day) => total + day.blocks.length, 0) <= 60, "too_many_blocks");

/** Calculate the complete batch before any write. Clock arithmetic never comes from the model. */
export function calculateWeeklyBlocks(input: z.output<typeof weeklyBlocksSchema>) {
  const clock = (minutes: number) =>
    `${Math.floor(minutes / 60)
      .toString()
      .padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
  const slots = [];
  for (const day of input.days) {
    const [hours, minutes] = day.start.split(":").map(Number);
    let cursor = hours! * 60 + minutes!;
    for (const block of day.blocks) {
      const end = cursor + block.duration_minutes;
      if (end >= 1440) return { ok: false as const, error: "schedule_crosses_midnight" };
      slots.push({ name: block.name, weekday: day.weekday, start: clock(cursor), end: clock(end) });
      cursor = end + input.break_minutes;
    }
  }
  return { ok: true as const, slots };
}
