// worker/lib/assistantIntent.ts — O QUE O COMPILADOR SEMÂNTICO DEVOLVE.
//
// Saiu de worker/lib/assistant.ts para que o roteamento (assistantRouting.ts) possa lê-lo sem
// arrastar D1, cifra e o loop de tools junto — e para que o contrato do compilador tenha um lugar
// só, do lado do schema JSON que o descreve ao modelo.
//
// REGRA QUE NÃO MUDA: nada aqui é autoridade. `explicit_write`, `proposal` e `write_request_quote`
// são INTERPRETAÇÃO do modelo; quem autoriza é worker/lib/assistantWritePolicy.ts, no Worker.

import { z } from "zod";
import {
  ASSISTANT_COMPLEXITIES,
  ASSISTANT_MISSING_FIELDS,
  ASSISTANT_PROPOSABLE_CAPABILITIES,
  ASSISTANT_TASK_KINDS,
  conceptById,
  domainOfConcept,
} from "./assistantProductMap";
import type { AssistantCapabilityDomain } from "./assistantCapabilityRegistry";
import { parseProviderJson } from "./assistantProvider";
import { WEEKDAY_NAMES, weekdayIndex } from "../../shared/weekday";

export type AssistantTaskKind = (typeof ASSISTANT_TASK_KINDS)[number];
export type AssistantComplexity = (typeof ASSISTANT_COMPLEXITIES)[number];

/** Proposta já NORMALIZADA para o formato das capabilities (dias em índice interno). Só existe
 *  quando o compilador entregou tudo que a capability exige; incompleta é descartada. */
export type AssistantProposal =
  | {
      capability: "add_rhythm_items";
      items: Array<{ title: string; moment: "manha" | "tarde" | "noite"; days?: number[] }>;
    }
  | { capability: "create_task"; title: string; date?: string };

export type AssistantUserIntent = {
  mode: "read" | "write" | "ambiguous";
  /** Estrutura nativa do eutimea a que a intenção pertence (worker/lib/assistantProductMap.ts).
   *  É o que o modelo classifica; `domain` abaixo é DERIVADO dele, nunca uma segunda classificação. */
  concept: string;
  domain: AssistantCapabilityDomain;
  /** O QUE a pessoa quer que aconteça — independente de ser escrita. */
  task_kind: AssistantTaskKind;
  /** QUANTO da rotina precisa ser lido. Este é o eixo que decide o cérebro do turno; `mode` não é
   *  mais proxy de complexidade (ver worker/lib/assistantRouting.ts). */
  complexity: AssistantComplexity;
  /** O que falta para a intenção virar execução. Alimenta a clarificação determinística. */
  missing_fields: string[];
  explicit_write: boolean;
  operation_hints: string[];
  /** `broad` = o turno atravessa a rotina inteira (analisar a semana, achar sobrecarga,
   *  reorganizar) — cross-domain por natureza. Ele recebe a superfície de produto inteira.
   *  `focused` = um pedido determinado, de um domínio só. */
  scope: "focused" | "broad";
  /** Se conhecimento externo genérico ajudaria ESTE turno. Nunca é autorização de nada: só decide
   *  se a capability de enrichment é anexada ao toolset. */
  enrichment_useful: boolean;
  availability?: {
    horizon?: "today" | "tomorrow" | "this_week" | "next_7" | "next_30";
    duration_minutes?: number;
    preferred_period?: "manha" | "tarde" | "noite";
  };
  /** Trecho do turno atual que o classificador aponta como o pedido de alteração. `undefined`
   *  significa "o provedor não mandou o campo" e cai na rede lexical; string vazia significa "não
   *  há pedido no texto" e NÃO autoriza nada (ver worker/lib/assistantWritePolicy.ts). */
  write_request_quote?: string;
  /** De quem é o dado. "other" nunca autoriza escrever na conta de quem enviou. */
  subject?: "self" | "other" | "unknown";
  /** As intenções em que o turno se decompõe. Vazio (ou ausente) = uma intenção só, a de `concept`. */
  intents?: Array<{ concept: string; write: boolean }>;
  /** Proposta executável do caminho quente, quando existe e está completa. */
  proposal?: AssistantProposal;
};

export const AMBIGUOUS_USER_INTENT: AssistantUserIntent = {
  mode: "ambiguous",
  concept: "other",
  domain: "other",
  task_kind: "clarify",
  complexity: "cross_domain",
  missing_fields: [],
  explicit_write: false,
  operation_hints: [],
  scope: "broad",
  enrichment_useful: false,
};

// `scope`, `enrichment_useful`, `task_kind` e `complexity` são REQUIRED no contrato mostrado ao
// modelo (para ele sempre emitir) mas OPCIONAIS aqui de propósito: se o modelo esquecer um deles, a
// classificação boa do resto não pode ser jogada fora junto. O default fail-closed cobre a ausência.
const proposalSchema = z
  .object({
    capability: z.enum(ASSISTANT_PROPOSABLE_CAPABILITIES),
    rhythm_items: z
      .array(
        z
          .object({
            title: z.string().min(1).max(120),
            period: z.enum(["manha", "tarde", "noite"]),
            days: z.array(z.enum(WEEKDAY_NAMES)).max(7),
          })
          .strict(),
      )
      .max(12),
    task_title: z.string().max(200),
    task_date: z.string().max(10),
  })
  .strict();

const assistantUserIntentSchema = z
  .object({
    mode: z.enum(["read", "write", "ambiguous"]),
    // O modelo classifica CONCEITO; o domínio de roteamento sai dele por tradução única. `domain`
    // continua aceito para não quebrar uma resposta antiga, mas o conceito manda quando existe.
    concept: z.string().min(1).max(40).optional(),
    domain: z
      .enum(["availability", "routine", "tasks", "agenda", "completion", "reading", "study", "other"])
      .optional(),
    task_kind: z.enum(ASSISTANT_TASK_KINDS).optional(),
    complexity: z.enum(ASSISTANT_COMPLEXITIES).optional(),
    missing_fields: z.array(z.enum(ASSISTANT_MISSING_FIELDS)).max(4).optional(),
    explicit_write: z.boolean(),
    operation_hints: z.array(z.string().min(1).max(80)).max(8),
    scope: z.enum(["focused", "broad"]).optional(),
    enrichment_useful: z.boolean().optional(),
    availability: z
      .object({
        horizon: z.enum(["today", "tomorrow", "this_week", "next_7", "next_30"]).optional(),
        duration_minutes: z.number().int().min(1).max(900).optional(),
        preferred_period: z.enum(["manha", "tarde", "noite"]).optional(),
      })
      .strict()
      .optional(),
    // Opcionais aqui pelo mesmo motivo de `scope`: um provedor que esqueça o campo novo não pode
    // fazer a classificação boa de mode/concept ser jogada fora junto. A ausência tem semântica
    // própria na política (rede lexical), diferente da string vazia (não há pedido).
    write_request_quote: z.string().max(200).optional(),
    subject: z.enum(["self", "other", "unknown"]).optional(),
    intents: z
      .array(z.object({ concept: z.string().min(1).max(40), write: z.boolean() }).strict())
      .max(6)
      .optional(),
    proposal: proposalSchema.optional(),
  })
  .strict();

/**
 * NORMALIZA a proposta bruta do compilador para o formato da capability — ou a descarta.
 *
 * Descartar é o caminho normal, não a exceção: uma proposta incompleta, com dia inválido ou com
 * capability que não corresponde ao conceito classificado simplesmente não existe, e o turno segue
 * pelo agente como sempre seguiu. Nunca é meio-executada.
 */
function normalizeProposal(
  raw: z.infer<typeof proposalSchema> | undefined,
  concept: string,
): AssistantProposal | undefined {
  if (!raw || raw.capability === "") return undefined;
  if (raw.capability === "add_rhythm_items") {
    // A capability é de Ritmo: propô-la para outro conceito seria justamente a corrupção de destino
    // que a fronteira de conceito fecha. A allowlist de execução recusaria depois; recusar aqui
    // evita gastar a tentativa.
    if (concept !== "rhythm") return undefined;
    const items = raw.rhythm_items
      .filter((item) => item.title.trim().length > 0)
      .map((item) => ({
        title: item.title.trim(),
        moment: item.period,
        ...(item.days.length > 0 ? { days: [...new Set(item.days.map(weekdayIndex))].sort((a, b) => a - b) } : {}),
      }));
    return items.length > 0 ? { capability: "add_rhythm_items", items } : undefined;
  }
  if (concept !== "tasks") return undefined;
  const title = raw.task_title.trim();
  if (!title) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.task_date) ? raw.task_date : undefined;
  return { capability: "create_task", title, ...(date ? { date } : {}) };
}

export function parseAssistantUserIntent(content: string | null): AssistantUserIntent {
  const parsed = assistantUserIntentSchema.safeParse(parseProviderJson(content));
  if (!parsed.success) return AMBIGUOUS_USER_INTENT;
  // Fail-closed nos dois sentidos: sem `scope`, o turno é tratado como amplo e recebe a superfície
  // inteira (nunca estreita sob dúvida); sem `enrichment_useful`, não há conhecimento externo. Sem
  // `complexity`, o turno é tratado como cross-domain — incerteza nunca ganha o caminho barato.
  //
  // O domínio é DERIVADO do conceito quando ele veio — uma verdade só. Se o conceito não veio (ou
  // não existe no mapa), cai no `domain` cru e, na falta dos dois, em "other", que alarga.
  const concept = parsed.data.concept && conceptById(parsed.data.concept) ? parsed.data.concept : undefined;
  // Conceito inventado é descartado da decomposição pelo mesmo critério da principal: o mapa é a
  // fonte da verdade sobre o que existe no produto.
  const intents = (parsed.data.intents ?? []).filter((entry) => conceptById(entry.concept));
  const value: AssistantUserIntent = {
    ...parsed.data,
    intents,
    concept: concept ?? "other",
    domain: concept ? domainOfConcept(concept) : (parsed.data.domain ?? "other"),
    task_kind: parsed.data.task_kind ?? "clarify",
    complexity: parsed.data.complexity ?? "cross_domain",
    missing_fields: parsed.data.missing_fields ?? [],
    scope: parsed.data.scope ?? "broad",
    enrichment_useful: parsed.data.enrichment_useful ?? false,
    proposal: normalizeProposal(parsed.data.proposal, concept ?? "other"),
  };
  // A write mode without explicit confirmation is never an authorization signal.
  if (value.mode !== "write" || !value.explicit_write) {
    return {
      ...value,
      explicit_write: false,
      mode: value.mode === "write" ? "ambiguous" : value.mode,
      proposal: undefined,
    };
  }
  return value;
}
