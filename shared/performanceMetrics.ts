import { z } from "zod";

/** Fração das aberturas do app que manda seus tempos ao servidor (#47). */
export const BOOT_TIMING_SAMPLE_RATE = 0.2;

const ms = z.number().int().min(0).max(120_000);

/** Amostra de abertura: só durações e a plataforma. Nada da conta, da tela ou do conteúdo. */
export const bootTimingSchema = z
  .object({
    platform: z.enum(["web", "ios", "android"]),
    // Havia sessão lembrada neste aparelho: o boot passou pelo cache cifrado local.
    remembered: z.boolean(),
    boot: ms,
    dexie_hydrate: ms.nullable(),
    first_paint_today: ms.nullable(),
  })
  .strict();

export type BootTiming = z.infer<typeof bootTimingSchema>;
