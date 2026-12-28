// shared/todayPriorities.ts — PRIORIDADES DO DIA (CONTRACTS.md §18). Contrato comum a cliente e Worker.
//
//   • Até 3 por conta e dia local, escolhidas entre o que está no Hoje; guardadas pela source_key.
//   • Escolher não conclui: a conclusão continua pela operação comum (src/lib/completion.ts).
//   • Pessoais: valem só para quem escolheu, mesmo num quadro compartilhado.
//   • Entre aparelhos e depois de offline, vence a escolha mais nova (client_updated_at).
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

/** Qual das duas escolhas fica: a mais nova; empate fica com a que já estava. */
export function newerPriorities<T extends { client_updated_at: number }>(current: T | null, incoming: T): T {
  return !current || incoming.client_updated_at > current.client_updated_at ? incoming : current;
}
