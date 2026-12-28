// worker/lib/assistantRouting.ts — QUEM ATENDE O TURNO, E POR QUÊ.
//
// O defeito que este arquivo existe para fechar: `mode` (read | write | ambiguous) estava sendo
// usado como proxy de COMPLEXIDADE. "eu quero começar o hábito de correr" não é escrita, logo não
// era "simples", logo herdava o modelo avançado no preflight E no loop — duas inferências caras,
// com raciocínio ligado, para chegar a uma pergunta de uma linha. Medido em produção: ~40s.
//
// Os eixos agora são quatro, e nenhum é derivado do outro:
//
//   task_kind        o que a pessoa quer que aconteça
//   complexity       quanto da rotina precisa ser lido
//   write_requested  se ela pediu alteração (nunca autoridade sozinha — ver assistantWritePolicy)
//   missing_fields   o que falta para a intenção ser executável
//
// O roteamento lê os quatro. A AUTORIDADE não passa por aqui: `hot_path` só sinaliza que existe
// uma proposta completa; quem autoriza continua sendo authorizeAssistantWrite, e quem executa
// continua sendo executeTool, com allowlist, schema e proveniência.

import type { AssistantUserIntent } from "./assistantIntent";

export type AssistantRouteKind =
  /** O compilador determinou capability e argumentos: o Worker executa e responde, sem um segundo
   *  modelo. Cai para o agente se qualquer validação recusar — nunca falha em silêncio. */
  | "hot_path"
  /** Falta um dado essencial e o destino é conhecido: a pergunta sai do Worker, sem modelo. */
  | "clarify"
  /** Trabalho agentic normal: uma estrutura, leitura local, o agente padrão. */
  | "default_agent"
  /** Análise que atravessa a rotina, turno inclassificável ou recuperação: o modelo avançado. */
  | "advanced_agent";

export type AssistantRoute = { kind: AssistantRouteKind; reason: string };

/**
 * Decide o atendimento do turno a partir do que o compilador já apurou. Sem inferência adicional e
 * sem tocar o banco: é função pura, e é por isso que ela é testável caso a caso.
 */
export function routeAssistantTurn(
  intent: AssistantUserIntent | undefined,
  options: { writeAuthorized: boolean },
): AssistantRoute {
  // Sem compilador (harness legado) não há eixo nenhum para ler: o fail-safe é o cérebro maior.
  if (!intent) return { kind: "advanced_agent", reason: "unclassified" };

  // CAMINHO QUENTE. A proposta só chega aqui completa (o parser descarta a incompleta), e só vale
  // com escrita autorizada pela política do Worker — a proposta do modelo nunca é a autorização.
  if (
    intent.proposal &&
    options.writeAuthorized &&
    intent.complexity === "local" &&
    intent.missing_fields.length === 0
  ) {
    return { kind: "hot_path", reason: `proposal:${intent.proposal.capability}` };
  }

  // CLARIFICAÇÃO LOCAL. A pessoa expressou uma vontade e falta dado; o destino provável já é
  // conhecido. Nada é gravado, e a pergunta não custa uma inferência.
  //
  // Uma intenção de ESCRITA autorizada nunca cai aqui: se ela pediu a alteração e falta um
  // parâmetro, quem resolve é o agente (ele pode buscar o item, ver a rotina e concluir).
  if (
    !options.writeAuthorized &&
    intent.complexity === "local" &&
    intent.missing_fields.length > 0 &&
    (intent.task_kind === "clarify" || intent.task_kind === "organize" || intent.task_kind === "suggest") &&
    intent.concept !== "other"
  ) {
    return { kind: "clarify", reason: `missing:${intent.missing_fields.join("+")}` };
  }

  // ALCANCE DE LEITURA decide o cérebro, não o poder de escrita. Um turno que atravessa a rotina
  // inteira é trabalho de análise; um pedido determinado é trabalho de execução.
  if (intent.complexity === "cross_domain" || intent.scope === "broad" || intent.task_kind === "analyze") {
    return { kind: "advanced_agent", reason: "cross_domain" };
  }
  // Conceito fora do mapa é incerteza semântica: o turno recebe a superfície ampla de leitura
  // (registry) e merece o cérebro maior para não deformar a intenção em algo executável.
  if (intent.concept === "other") return { kind: "advanced_agent", reason: "concept_other" };

  return { kind: "default_agent", reason: `local:${intent.concept}` };
}
