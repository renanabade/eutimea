import { z } from "zod";
import type { AssistantTextPolicy } from "./assistantProvenance";

/** Os mesmos domínios que o preflight semântico devolve (AssistantUserIntent.domain). Uma lista
 * só: o roteamento de toolset lê exatamente o que o classificador escreve, sem tradução no meio. */
export type AssistantCapabilityDomain =
  "availability" | "routine" | "tasks" | "agenda" | "completion" | "reading" | "study" | "finance" | "other";

export const ASSISTANT_CAPABILITY_DOMAINS = [
  "availability",
  "routine",
  "tasks",
  "agenda",
  "completion",
  "reading",
  "study",
  "finance",
  "other",
] as const satisfies readonly AssistantCapabilityDomain[];

/**
 * `gate` é COMO a capability entra numa rodada — a única coisa que o roteamento precisa saber:
 *
 * - `core`         resolução de referente. Vai em todo turno: é com overview/busca que o modelo
 *                  descobre QUAL item a pessoa quis dizer antes de mutar (RESOLUÇÃO no prompt).
 * - `domain`       operação de produto; entra só quando o bucket do domínio entra.
 * - `availability` leitura cara de janela livre; entra por relevância, não por reflexo.
 * - `routine_map`  releitura do mapa de fontes. O mapa JÁ chega pronto no prompt, então esta tool
 *                  só faz sentido quando o próprio turno pode deixá-lo obsoleto.
 * - `source_admin` administração de fonte (renomear); vale para qualquer escrita, não para um domínio.
 * - `enrichment`   conhecimento externo. Nunca compete com operação de produto (ver `tier`).
 */
export type AssistantCapabilityGate =
  "core" | "domain" | "availability" | "routine_map" | "source_admin" | "enrichment";

export type AssistantCapabilityMetadata = {
  mutates: boolean;
  sourceTypes: string[];
  risk: "read" | "common_write" | "destructive_write" | "external_read";
  authorization: "account" | "explicit_write" | "preference";
  /** `operation` = superfície executável do eutimea. `enrichment` = conhecimento externo, anexado
   *  à parte e nunca membro de PRODUCT_FULL. É esta linha que separa CRUD de pesquisa de fundo. */
  tier: "operation" | "enrichment";
  gate: AssistantCapabilityGate;
  /** Preenchido se e somente se `gate === "domain"`. */
  domains: readonly AssistantCapabilityDomain[];
  /** Criar ou renomear fonte deixa o mapa pré-carregado desatualizado — e só aí get_routine_map
   *  tem função. Deriva a presença da tool em vez de mantê-la ligada por precaução. */
  invalidatesRoutineMap?: boolean;
  /** Quais campos desta capability são TEXTO DA PESSOA e não podem chegar ao banco reescritos pelo
   *  modelo (ver worker/lib/assistantProvenance.ts). Declarado aqui, junto do resto do contrato da
   *  capability, para que uma capability nova não possa esquecer de declarar sem que se veja. */
  textPolicy?: AssistantTextPolicy;
};

export type AssistantToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};
type ToolDefinition = AssistantToolDefinition;

/** O que o preflight já sabe do turno, reduzido ao que muda o toolset. Nada aqui é autorização:
 *  quem autoriza escrita continua sendo executeTool. */
export type AssistantToolsetSelection = {
  mode: "read" | "write" | "ambiguous";
  domain: AssistantCapabilityDomain;
  /** Domínios de todas as intenções do turno, inclusive consultas secundárias. */
  readDomains?: readonly AssistantCapabilityDomain[];
  scope: "focused" | "broad";
  enrichment: boolean;
  /** `operation_hints` do preflight: capabilities que ele achou prováveis. Segundo sinal, já
   *  calculado e até aqui descartado, que conserta justamente onde `domain` é frágil — uma ordem
   *  de recorrência classificada como "tasks" ainda traz `cancel_event_occurrence` na dica, e é
   *  ela que puxa o bucket de agenda de volta. Nunca autoriza nada: em turno de leitura, uma dica
   *  de mutação é ignorada. */
  hints?: readonly string[];
  /**
   * Capabilities que o CONCEITO de produto identificado admite — derivadas do registry a partir do
   * tipo de fonte dele (ver worker/lib/assistantProductMap.ts). Quando presente, ela É o teto de
   * mutação do turno, em QUALQUER escopo ou modo.
   *
   * É o que impede o comportamento de menu de tools. Sem isto, "quero escrever sobre meu dia" cai
   * em domínio "other", alarga para a superfície inteira e põe `create_task` na mesa — e o modelo
   * escolhe a tarefa porque tarefa é o que ele sabe criar. Com isto, um conceito sem capability de
   * escrita (Caderno) recebe uma lista VAZIA e o turno fica estruturalmente incapaz de mutar: a
   * resposta certa deixa de depender da boa vontade do modelo.
   */
  conceptCapabilities?: readonly string[];
  /**
   * NAO HOUVE classificacao - nao "a classificacao deu other". A distincao existe porque as duas
   * situacoes pedem o oposto uma da outra:
   *
   *   sem classificador (harness legado, preflight indisponivel) -> fail-safe ABERTO: o turno recebe
   *     a superficie de produto inteira, porque estreitar sem saber nada trancaria pedido legitimo.
   *   classificador disse "other" -> fail-safe FECHADO: "other" e uma resposta, e o mapa de produto
   *     a define como "nao corresponde a nenhuma estrutura nativa do eutimea". Dar a superficie
   *     inteira a esse turno e exatamente a corrupcao de destino por affordance.
   */
  unclassified?: boolean;
  /**
   * AS ESTRUTURAS QUE ESTE TURNO PODE MUTAR. Uma mensagem real não tem um assunto só:
   *
   *   "POOA segunda 19h. Prova dia 28. Dentista quarta 14h. Academia terça e quinta à noite."
   *
   * são quatro intenções independentes — Grade, Estudos, Agenda e Ritmo — e a arquitetura anterior
   * tinha um campo `concept`, singular. Ela escolhia o conceito dominante e deformava o resto para
   * caber nele: os quatro pedidos viravam quatro eventos de agenda, ou três eram simplesmente
   * ignorados.
   *
   * Quando presente, esta lista substitui `domain`/`conceptCapabilities` no cálculo da autoridade.
   * O alcance de LEITURA continua sendo um só, porque ler amplo nunca foi o problema.
   */
  structures?: readonly AssistantAuthorizedStructure[];
};

/** Uma estrutura de produto que este turno pode mutar: o bucket dela, ou o teto do conceito quando
 *  o conceito conhece as próprias capabilities. */
export type AssistantAuthorizedStructure = {
  domain: AssistantCapabilityDomain;
  conceptCapabilities?: readonly string[];
};

export type AssistantToolset<TName extends string> = {
  names: TName[];
  definitions: ToolDefinition[];
  /** Semântica de estrutura que só faz sentido junto das tools escolhidas. */
  notes: string[];
  /** Quando o turno recebeu a superfície de MUTAÇÃO inteira — ou seja, quando não há mais para
   *  onde alargar na recuperação. Alcance de leitura amplo não conta: ele nunca deu poder nenhum. */
  widened: boolean;
};

function jsonSchemaShape(definition: ToolDefinition): { properties: string[]; required: string[] } {
  const parameters = (definition.function.parameters ?? {}) as {
    properties?: Record<string, unknown>;
    required?: unknown;
  };
  return {
    properties: Object.keys(parameters.properties ?? {}).sort(),
    required: [...(Array.isArray(parameters.required) ? (parameters.required as string[]) : [])].sort(),
  };
}

/** Chaves e obrigatoriedade do zod, sem conversor genérico: só o suficiente para provar que o
 *  contrato mostrado ao modelo e o contrato validado no Worker falam do mesmo objeto. Derivação
 *  completa zod→JSON-Schema é outra rodada — aqui o objetivo é travar drift, não gerar schema. */
function zodShape(schema: z.ZodTypeAny): { properties: string[]; required: string[] } | null {
  if (!(schema instanceof z.ZodObject)) return null;
  const entries = Object.entries(schema.shape as Record<string, z.ZodTypeAny>);
  return {
    properties: entries.map(([key]) => key).sort(),
    required: entries
      .filter(([, value]) => !value.isOptional())
      .map(([key]) => key)
      .sort(),
  };
}

/**
 * Um único registro runtime liga contrato do provedor, validação, metadados, roteamento e execução.
 * A construção falha cedo se uma dessas faces divergir — nenhuma capability pode aparecer para o
 * modelo sem schema/executor, nem ser executável sem aparecer no contrato do modelo.
 *
 * Três conjuntos, nomeados para não se confundirem:
 *   LEGACY_FULL  = tudo que o runtime mandava antes desta reforma (produto + enrichment).
 *   PRODUCT_FULL = a superfície executável do eutimea, SEM conhecimento externo. É o teto de
 *                  cobertura e o alvo de alargamento quando o turno é incerto.
 *   ENRICHMENT   = conhecimento externo, anexado à parte e só quando autorizado.
 */
export function createAssistantCapabilityRegistry<TName extends string, TContext, TResult>(input: {
  definitions: readonly ToolDefinition[];
  schemas: Record<TName, z.ZodTypeAny>;
  metadata: Record<TName, AssistantCapabilityMetadata>;
  /** Semântica de estrutura por domínio, entregue junto do bucket. Fica por DOMÍNIO e não por
   *  capability de propósito: a desambiguação de recorrência descreve a relação ENTRE as seis
   *  tools de agenda — por capability seria o mesmo parágrafo repetido seis vezes na rodada. */
  domainNotes?: Partial<Record<AssistantCapabilityDomain, string>>;
  dispatch: (name: TName, args: unknown, context: TContext) => Promise<TResult>;
}) {
  const definitions = new Map(input.definitions.map((definition) => [definition.function.name, definition]));
  const names = Object.keys(input.schemas) as TName[];
  for (const name of names) {
    if (!definitions.has(name) || !input.metadata[name]) throw new Error(`assistant_capability_incomplete:${name}`);
  }
  for (const name of definitions.keys()) {
    if (!(name in input.schemas) || !(name in input.metadata)) throw new Error(`assistant_capability_orphan:${name}`);
  }

  for (const name of names) {
    const meta = input.metadata[name];
    // `domains` existe exatamente para o gate que o consome; fora dele é metadado morto que
    // envelhece sem ninguém perceber.
    if ((meta.gate === "domain") !== meta.domains.length > 0)
      throw new Error(`assistant_capability_domains_mismatch:${name}`);
    if ((meta.gate === "enrichment") !== (meta.tier === "enrichment"))
      throw new Error(`assistant_capability_tier_mismatch:${name}`);
    // Drift entre o que o modelo vê e o que o Worker valida.
    const declared = jsonSchemaShape(definitions.get(name)!);
    const validated = zodShape(input.schemas[name]);
    if (!validated) throw new Error(`assistant_capability_schema_unreadable:${name}`);
    if (declared.properties.join(",") !== validated.properties.join(","))
      throw new Error(`assistant_capability_properties_drift:${name}`);
    if (declared.required.join(",") !== validated.required.join(","))
      throw new Error(`assistant_capability_required_drift:${name}`);
  }

  const productFull = names.filter((name) => input.metadata[name].tier === "operation");
  const enrichment = names.filter((name) => input.metadata[name].tier === "enrichment");
  const byGate = (gate: AssistantCapabilityGate) => names.filter((name) => input.metadata[name].gate === gate);
  const core = byGate("core");
  const readOnlyProduct = productFull.filter((name) => !input.metadata[name].mutates);

  const definitionsOf = (selected: readonly TName[]) => selected.map((name) => definitions.get(name)!);

  /**
   * ALCANCE DE LEITURA E AUTORIDADE DE MUTAÇÃO SÃO DUAS COISAS, e confundi-las era o buraco.
   *
   * Antes, `broad` (o turno atravessa a rotina inteira), `ambiguous` e o domínio "other" caíam todos
   * num único `widened` que entregava PRODUCT_FULL - mutações inclusive. Medido: `study/timetable +
   * focused` recebia 4 tools sem `create_event`; o MESMO conceito com `scope=broad` recebia 21, com
   * `create_event` junto. Ou seja: pedir uma análise ampla ampliava o poder de escrever, e a
   * fronteira de conceito valia só quando o preflight acertava o escopo.
   *
   * A regra nova, em uma linha: alargar é de ALCANCE, nunca de PERMISSÃO.
   *
   *   leitura   alarga por incerteza (broad, ambíguo, domínio fora do mapa) - é barato e é o que
   *             permite ao modelo entender a rotina antes de decidir.
   *   mutação   nunca alarga por incerteza. Vem do conceito quando ele é conhecido, do bucket do
   *             domínio quando não é, e de lugar nenhum quando o classificador disse "other".
   */
  function select(selection: AssistantToolsetSelection): AssistantToolset<TName> {
    const chosen = new Set<TName>(core);
    const mutating = new Set<TName>();
    const unclassified = selection.unclassified === true;

    // -- ALCANCE DE LEITURA --------------------------------------------------------------------
    // `routine_map` fica de fora até do alargamento: ela NUNCA entra por alcance, só pela regra de
    // invalidação abaixo. Num turno de leitura ampla não há mutação capaz de envelhecer o mapa,
    // então oferecê-la seria pagar um schema por uma releitura que não tem o que reler.
    const readWide =
      unclassified || selection.scope === "broad" || selection.mode === "ambiguous" || selection.domain === "other";
    if (readWide) {
      for (const name of readOnlyProduct) if (input.metadata[name].gate !== "routine_map") chosen.add(name);
    } else if (
      [selection.domain, ...(selection.structures ?? []).map((structure) => structure.domain)].some(
        (domain) => domain === "availability" || domain === "agenda",
      )
    ) {
      // Janela livre é leitura cara: entra quando a pergunta é de disponibilidade ou quando marcar
      // horário exige enxergar o que já está ocupado — em qualquer uma das intenções do turno.
      for (const name of byGate("availability")) chosen.add(name);
    }

    // -- AUTORIDADE DE MUTAÇÃO -------------------------------------------------------------------
    // Uma estrutura por intenção: a mesma mensagem pode pedir Grade, Estudos, Agenda e Ritmo, e
    // cada uma traz a autoridade DELA. Sem `structures`, o turno tem uma estrutura só — o
    // comportamento de antes, escrito como caso particular em vez de como regra separada.
    const structures = selection.structures ?? [
      { domain: selection.domain, conceptCapabilities: selection.conceptCapabilities },
    ];
    const readDomains = new Set([
      selection.domain,
      ...(selection.readDomains ?? []),
      ...structures.map((structure) => structure.domain),
    ]);
    for (const name of readOnlyProduct) {
      if (input.metadata[name].domains.some((domain) => readDomains.has(domain))) chosen.add(name);
    }
    if (selection.mode !== "read") {
      if (unclassified) {
        // Sem classificador não há fronteira a respeitar; o portão continua sendo executeTool.
        for (const name of productFull) if (input.metadata[name].mutates) mutating.add(name);
      } else {
        for (const structure of structures) {
          if (structure.conceptCapabilities !== undefined) {
            // Conceito conhecido: ele é o TETO, e vale em qualquer escopo. Lista vazia = estrutura
            // sem porta, que é a resposta certa para Caderno.
            // Só ESCRITA DE CONTEÚDO entra pelo conceito. Renomear a fonte vem no mesmo derivado (é
            // uma capability daquele tipo de fonte) e ficaria de carona: uma Grade em que só dá para
            // trocar o nome não é uma Grade editável.
            for (const name of structure.conceptCapabilities) {
              const candidate = name as TName;
              const meta = input.metadata[candidate];
              if (names.includes(candidate) && meta?.tier === "operation" && meta.gate === "domain" && meta.mutates)
                mutating.add(candidate);
            }
            continue;
          }
          for (const name of byGate("domain")) {
            if (input.metadata[name].mutates && input.metadata[name].domains.includes(structure.domain))
              mutating.add(name);
          }
        }
        // O HINT REPARA A ESTRUTURA IRMÃ — e só ela.
        //
        // Defeito real, reproduzido em 2026-09-04 com o preflight de produção: "cadastra a grade da
        // faculdade: segunda GEO 08:00, quarta POOA 10:00" volta com `concept: "study"` e
        // `operation_hints: ["upsert_timetable_slots"]`. O conceito coarse (Estudos e Grade são o
        // MESMO domínio) virava teto e derrubava justamente a capability que o classificador tinha
        // nomeado certo — a pessoa recebia "não tenho permissão para gravar nessa fonte" para um
        // pedido que o Worker já havia autorizado.
        //
        // Por que isto NÃO reabre a fronteira que a rodada anterior fechou: o hint só entra quando
        // nomeia uma capability REGISTRADA, de escrita de conteúdo, DO MESMO DOMÍNIO da estrutura
        // que o turno já podia mutar. Um turno de Ritmo continua sem alcançar a Agenda por hint —
        // domínios diferentes, e é essa a substituição de destino que precisava ser barrada. O que
        // se conserta aqui é confusão entre irmãs dentro da mesma família, que é o erro que o
        // classificador realmente comete.
        const structureDomains = new Set(structures.map((structure) => structure.domain));
        for (const hint of selection.hints ?? []) {
          const candidate = hint as TName;
          const meta = input.metadata[candidate];
          if (!names.includes(candidate) || !meta) continue;
          if (meta.tier !== "operation" || meta.gate !== "domain" || !meta.mutates) continue;
          if (meta.domains.some((domain) => structureDomains.has(domain))) mutating.add(candidate);
        }
      }
      for (const name of mutating) chosen.add(name);
      // ADMINISTRAÇÃO DE FONTE É INTENÇÃO PRÓPRIA, não brinde de quem escreve conteúdo dentro dela.
      // "adicione GEO à Grade" não é pedido para renomear a Grade; oferecer as duas juntas convida a
      // troca. Entra apenas quando o preflight nomeou a operação.
      const askedSourceAdmin = (selection.hints ?? []).some(
        (hint) => input.metadata[hint as TName]?.gate === "source_admin",
      );
      if (askedSourceAdmin || unclassified) for (const name of byGate("source_admin")) chosen.add(name);
    }

    // O mapa de fontes já chega pronto no prompt; reler só faz sentido se este turno puder
    // desatualizá-lo. Deriva da própria seleção em vez de ficar ligado por precaução.
    if ([...chosen].some((name) => input.metadata[name].invalidatesRoutineMap)) {
      for (const name of byGate("routine_map")) chosen.add(name);
    }
    // Conhecimento externo nunca entra por bucket nem por alargamento: só pelo portão próprio, e
    // nunca num turno de escrita - "mova dentista pra sexta" não tem o que pesquisar.
    if (selection.enrichment && selection.mode !== "write") for (const name of enrichment) chosen.add(name);

    // Ordem estável: a ordem canônica das definitions, nunca a de inserção no Set.
    const ordered = names.filter((name) => chosen.has(name));
    // A nota do domínio acompanha as tools daquele domínio que REALMENTE entraram - derivada do
    // resultado, não de um paralelo mantido à mão que envelhece quando a seleção muda.
    const activeDomains = new Set<AssistantCapabilityDomain>();
    for (const name of chosen) for (const domain of input.metadata[name].domains) activeDomains.add(domain);
    const notes = ASSISTANT_CAPABILITY_DOMAINS.filter((domain) => activeDomains.has(domain))
      .map((domain) => input.domainNotes?.[domain])
      .filter((note): note is string => typeof note === "string" && note.length > 0);
    // `widened` significa uma coisa só: o turno recebeu a superfície de MUTAÇÃO inteira. É o que o
    // runtime consulta para saber se ainda há para onde alargar na recuperação.
    const widened =
      mutating.size > 0 && productFull.every((name) => !input.metadata[name].mutates || mutating.has(name));
    return { names: ordered, definitions: definitionsOf(ordered), notes, widened };
  }

  // Nenhuma capability de produto pode ficar inalcançável por acidente de roteamento. Isto roda na
  // CONSTRUÇÃO, não só em teste: um bucket esquecido derruba o Worker na primeira importação em vez
  // de virar uma capacidade que silenciosamente nunca é oferecida.
  //
  // A varredura EXCLUI de propósito o alargamento (broad / ambiguous / domain "other"). Incluí-lo
  // tornaria a checagem vazia — ele devolve productFull inteiro, então tudo "passaria" mesmo com
  // todos os buckets vazios. A propriedade que interessa é mais forte: toda capability é alcançável
  // por uma seleção FOCADA de verdade, não só por acidente de incerteza.
  const reachable = new Set<TName>();
  for (const mode of ["read", "write"] as const) {
    for (const domain of ASSISTANT_CAPABILITY_DOMAINS.filter((entry) => entry !== "other")) {
      for (const name of select({ mode, domain, scope: "focused", enrichment: true }).names) reachable.add(name);
      // Administração de fonte só entra quando pedida: a varredura precisa pedi-la, senão a
      // checagem acusaria "inalcançável" justamente a capability que ganhou portão próprio.
      for (const admin of byGate("source_admin")) {
        for (const name of select({ mode, domain, scope: "focused", enrichment: true, hints: [admin] }).names)
          reachable.add(name);
      }
    }
  }
  for (const name of productFull) if (!reachable.has(name)) throw new Error(`assistant_capability_unreachable:${name}`);

  return {
    /** LEGACY_FULL — o toolset de antes da reforma (produto + enrichment), na ordem canônica.
     *  Continua exportado como baseline de benchmark e caminho de compatibilidade. */
    definitions: input.definitions,
    productFull,
    enrichment,
    names,
    select,
    definitionsFor: (selected: readonly TName[]) => definitionsOf(selected),
    /** Catálogo compacto: uma linha por capability. Usado pelo bench e pelo braço de discovery
     *  explícito, se ele chegar a ser medido. */
    catalog: (selected: readonly TName[] = names) =>
      selected.map((name) => `${name}: ${definitions.get(name)!.function.description}`),
    get(name: string) {
      if (!(name in input.schemas)) return null;
      const capabilityName = name as TName;
      return {
        name: capabilityName,
        schema: input.schemas[capabilityName],
        ...input.metadata[capabilityName],
        execute: (args: unknown, context: TContext) => input.dispatch(capabilityName, args, context),
      };
    },
    capabilitiesForSource(sourceType: string): TName[] {
      return names.filter((name) => input.metadata[name].sourceTypes.includes(sourceType));
    },
  };
}
