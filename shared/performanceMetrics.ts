import { z } from "zod";

/** Fraction of app opens that send their timings to the server (#47). */
export const BOOT_TIMING_SAMPLE_RATE = 0.2;

const ms = z.number().int().min(0).max(120_000);

/** Open sample: only durations and the platform. Nothing from the account, screen or content. */
export const bootTimingSchema = z
  .object({
    platform: z.enum(["web", "ios", "android"]),
    // There was a remembered session on this device: boot went through the local encrypted cache.
    remembered: z.boolean(),
    boot: ms,
    dexie_hydrate: ms.nullable(),
    first_paint_today: ms.nullable(),
  })
  .strict();

export type BootTiming = z.infer<typeof bootTimingSchema>;
