// shared/todayPriorities.ts: PRIORITIES OF THE DAY (CONTRACTS.md §18). Contract common to client and Worker.
//
//   • Up to 3 per account and local day, chosen among what is on Today; stored by source_key.
//   • Choosing does not complete: completion goes through the common operation (src/lib/completion.ts).
//   • Personal: valid only for who chose them, even on a shared board.
//   • Across devices and after being offline, the newest choice wins (client_updated_at).
import { z } from "zod";
import { isoDateStr } from "./dateSchema";

export const TODAY_PRIORITIES_MAX = 3;

export const todayPrioritiesSchema = z
  .object({
    date: isoDateStr,
    keys: z
      .array(z.string().min(3).max(300))
      .max(TODAY_PRIORITIES_MAX)
      .refine((keys) => new Set(keys).size === keys.length, { message: "duplicate_key" }),
    client_updated_at: z.number().int().nonnegative().safe(),
  })
  .strict();
export type TodayPriorities = z.infer<typeof todayPrioritiesSchema>;

/** Which of the two choices stays: the newest; a tie keeps the one already there. */
export function newerPriorities<T extends { client_updated_at: number }>(current: T | null, incoming: T): T {
  return !current || incoming.client_updated_at > current.client_updated_at ? incoming : current;
}
