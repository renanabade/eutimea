// worker/lib/assistantWritePolicy.ts — QUEM AUTORIZA A ESCRITA É O WORKER.
//
// Até esta rodada, a autorização de mutação era, na prática, um campo do JSON que o próprio modelo
// devolvia: `mode === "write" && explicit_write`. O classificador é bom nisso, mas a consequência
// arquitetural é que uma frase que apenas CONTÉM uma estrutura — uma grade colada, o horário de
// outra pessoa, um texto importado — podia ser lida como ordem de persistir. E "conteúdo colado não
// é ordem" é justamente a fronteira que o produto não pode errar.
//
// O que muda: o modelo continua INTERPRETANDO (é o que modelos fazem bem) e passa a ter de mostrar
// a EVIDÊNCIA — o trecho do turno atual que constitui o pedido. O Worker não refaz a semântica com
// regex; ele confere três coisas determinísticas:
//
//   1. a evidência EXISTE no turno atual (não foi inventada, não veio do histórico, não veio de
//      dentro do conteúdo colado sendo tratado como instrução);
//   2. o SUJEITO do pedido é a própria pessoa — "o horário do Ryan" não autoriza escrever na conta
//      de quem enviou;
//   3. quando não há evidência, existe um caminho de CONFIRMAÇÃO: uma resposta afirmativa curta a
//      uma pergunta que o próprio Assistente fez no turno anterior.
//
// O léxico de afirmação e o de verbo de mutação andam nos SEIS idiomas ao mesmo tempo (mesma razão
// de worker/lib/assistantLanguage.ts): a pessoa escreve no idioma que quiser, independente da tela.

/** Normalização para COMPARAR texto, nunca para guardar. Tira acento, caixa e pontuação para que
 *  uma citação correta não seja recusada por causa de vírgula ou maiúscula — mas continua exigindo
 *  as MESMAS palavras, na mesma ordem, dentro do turno atual. */
export function normalizeForEvidence(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A citação é real? Substring da mensagem normalizada. Citação vazia, de uma palavra irrelevante
 *  ou ausente do turno não vale — o objetivo é provar que o pedido está no texto que a pessoa
 *  acabou de escrever. */
export function evidenceIsInTurn(message: string, quote: string | undefined): boolean {
  if (!quote) return false;
  const needle = normalizeForEvidence(quote);
  if (needle.length < 3) return false;
  return normalizeForEvidence(message).includes(needle);
}

/** Verbos de pedido de alteração nos seis idiomas. NÃO é o portão — é a rede de segurança para o
 *  dia em que o classificador devolver a classificação sem a citação (modelo trocado, resposta
 *  truncada). Sem ela, uma omissão do provedor trancaria a escrita do produto inteiro. */
const MUTATION_VERBS = [
  // pt
  "cri(?:e|a|ar)",
  "adicion(?:e|a|ar)",
  "inclu(?:a|i|ir)",
  "cadastr(?:e|a|ar)",
  "registr(?:e|a|ar)",
  "coloc(?:a|ar)",
  "coloqu(?:e|em)",
  "agend(?:e|a|ar)",
  "mud(?:e|a|ar)",
  "alter(?:e|a|ar)",
  "atualiz(?:e|a|ar)",
  "corrij(?:a)",
  "corrig(?:e|ir)",
  "troc(?:a|ar|ue)",
  "renome(?:ie|ia|ar)",
  "edit(?:e|a|ar)",
  "remarc(?:a|ar|que)",
  "adi(?:e|a|ar)",
  "mov(?:a|e|er)",
  "apag(?:a|ar|ue)",
  "exclu(?:a|i|ir)",
  "remov(?:a|e|er)",
  "delet(?:e|a|ar)",
  "cancel(?:e|a|ar)",
  "conclu(?:a|i|ir)",
  "marc(?:a|ar|que)",
  "finaliz(?:e|a|ar)",
  "reabr(?:a|e|ir)",
  "desmarc(?:a|ar|que)",
  "anot(?:e|a|ar)",
  "salv(?:e|a|ar)",
  "guard(?:e|a|ar)",
  "escrev(?:a|e|er)",
  "bot(?:a|e|ar)",
  "deix(?:a|e|ar)",
  "poe",
  "ponha",
  "pass(?:a|e|ar)",
  "junta(?:r)?",
  // "par(?:e|ar)" e NÃO "par(?:a|e|ar)": "para" é preposição em quase toda frase em português, e
  // um verbo que casa com preposição transforma o léxico num sim para tudo.
  "par(?:e|ar)",
  "tir(?:a|e|ar)",
  "antecip(?:a|e|ar)",
  "reagend(?:a|e|ar)",
  "termin(?:a|e|ar)",
  "complet(?:a|e|ar)",
  // ORGANIZAR é pedido de escrita, e faltava: "organiza meu semestre" é a frase da jornada
  // acadêmica inteira, e sem este verbo o pacote chegava até a capability e morria em
  // `evidence_not_in_turn` — o Assistente respondia sem gravar nada.
  "organiz(?:a|e|ar)",
  "cadastr(?:a|e|ar)",
  "monta(?:r)?",
  "mont(?:e)?",
  "estrutur(?:a|e|ar)",
  "preench(?:a|e|er)",
  "arquiv(?:e|a|ar)",
  "desarquiv(?:e|a|ar)",
  "limp(?:a|e|ar|eza)",
  // Pedir que o Assistente FAÇA o que está em jogo também é pedido: "preciso muito que faça",
  // "faz a limpeza", "continua", "resolve isso". Só imperativo/subjuntivo: "faço"/"fazer" aparecem
  // em perguntas ("o que eu faço?", "como fazer?").
  "faz",
  "faca",
  "facam",
  "execut(?:a|e)",
  "continu(?:a|e)",
  "prossig(?:a)",
  "sig(?:a)",
  "resolv(?:a|e)",
  "consert(?:a|e)",
  "arrum(?:a|e)",
  "aplic(?:a|que)",
  "refa(?:z|ca)",
  "desfa(?:z|ca)",
  // en
  "fill",
  "fill in",
  "add",
  "create",
  "schedule",
  "register",
  "put",
  "set up",
  "log",
  "save",
  "record",
  "change",
  "update",
  "edit",
  "rename",
  "move",
  "reschedule",
  "postpone",
  "delete",
  "remove",
  "cancel",
  "clear",
  "complete",
  "mark",
  "reopen",
  "uncheck",
  "write",
  "write down",
  "organize",
  "organise",
  "set",
  "plan",
  "archive",
  "unarchive",
  "do it",
  "go ahead",
  "proceed",
  "continue",
  "fix",
  "clean up",
  "apply",
  "redo",
  "undo",
  // es
  "rellena",
  "rellenar",
  "agrega",
  "agregar",
  "anade",
  "anadir",
  "crea",
  "crear",
  "registra",
  "registrar",
  "programa",
  "cambia",
  "cambiar",
  "actualiza",
  "actualizar",
  "mueve",
  "mover",
  "renombra",
  "renombrar",
  "borra",
  "borrar",
  "elimina",
  "eliminar",
  "cancela",
  "cancelar",
  "marca",
  "marcar",
  "escribe",
  "escribir",
  "organiza",
  "organizar",
  "archiva",
  "archivar",
  "limpia",
  "limpiar",
  "haz",
  "hazlo",
  "haga",
  "continua",
  "sigue",
  "arregla",
  "corrige",
  "aplica",
  // fr
  "remplis",
  "remplir",
  "ajoute",
  "ajouter",
  "cree",
  "creer",
  "enregistre",
  "enregistrer",
  "programme",
  "planifie",
  "change",
  "changer",
  "modifie",
  "modifier",
  "deplace",
  "deplacer",
  "renomme",
  "renommer",
  "supprime",
  "supprimer",
  "annule",
  "annuler",
  "coche",
  "cocher",
  "ecris",
  "ecrire",
  "organise",
  "organiser",
  "archive",
  "archiver",
  "nettoie",
  "nettoyer",
  "fais",
  "fais le",
  "faites",
  "continue",
  "corrige",
  "applique",
  // it
  "compila",
  "compilare",
  "riempi",
  "riempire",
  "aggiungi",
  "aggiungere",
  "crea",
  "creare",
  "registra",
  "registrare",
  "programma",
  "cambia",
  "cambiare",
  "modifica",
  "modificare",
  "sposta",
  "spostare",
  "rinomina",
  "rinominare",
  "elimina",
  "eliminare",
  "cancella",
  "cancellare",
  "segna",
  "segnare",
  "correggi",
  "scrivi",
  "scrivere",
  "organizza",
  "organizzare",
  "archivia",
  "archiviare",
  "pulisci",
  "pulire",
  "fai",
  "fallo",
  "continua",
  "procedi",
  "applica",
  // de
  "fulle",
  "fullen",
  "ausfullen",
  "fuge hinzu",
  "hinzufugen",
  "erstelle",
  "erstellen",
  "lege an",
  "anlegen",
  "trage ein",
  "eintragen",
  "andere",
  "andern",
  "aktualisiere",
  "aktualisieren",
  "verschiebe",
  "verschieben",
  "benenne um",
  "losche",
  "loschen",
  "entferne",
  "entfernen",
  "storniere",
  "stornieren",
  "markiere",
  "markieren",
  "schreibe",
  "schreiben",
  "notiere",
  "organisiere",
  "organisieren",
  "archiviere",
  "archivieren",
  "raume auf",
  "aufraumen",
  "mach",
  "mach das",
  "mache",
  "fahre fort",
  "korrigiere",
  "behebe",
].join("|");

const MUTATION_VERB_PATTERN = new RegExp(`(?:^|\\s)(?:${MUTATION_VERBS})(?:\\s|$)`, "u");

/** Evidência de pedido no próprio texto, para quando a citação não veio. Roda sobre o texto
 *  normalizado (sem acento), por isso o léxico acima também é escrito sem acento. */
export function lexicalWriteEvidence(message: string): boolean {
  return MUTATION_VERB_PATTERN.test(normalizeForEvidence(message));
}

/** Afirmações curtas nos seis idiomas. Só valem como autorização quando respondem a uma pergunta
 *  que o próprio Assistente fez — nunca sozinhas. */
const AFFIRMATIONS = new Set([
  "sim",
  "isso",
  "isso mesmo",
  "pode",
  "pode sim",
  "por favor",
  "claro",
  "exato",
  "correto",
  "ok",
  "beleza",
  "manda",
  "vai",
  "faz",
  "faca",
  "confirmo",
  "confirma",
  "certo",
  "aham",
  "uhum",
  "yes",
  "yep",
  "yeah",
  "sure",
  "please",
  "go ahead",
  "do it",
  "confirm",
  "confirmed",
  "right",
  "si",
  "claro que si",
  "hazlo",
  "adelante",
  "confirmo",
  "vale",
  "oui",
  "vas y",
  "allez y",
  "fais le",
  "d accord",
  "confirme",
  "si grazie",
  "certo",
  "procedi",
  "fallo",
  "confermo",
  "ja",
  "ja bitte",
  "mach das",
  "bitte",
  "genau",
  "bestatige",
  "bestatigt",
]);

export function isShortAffirmation(message: string): boolean {
  const normalized = normalizeForEvidence(message);
  if (normalized.length > 24) return false;
  return AFFIRMATIONS.has(normalized);
}

/** Onde o pedido da própria pessoa pode estar. Numa mensagem curta, nela toda. Numa longa (texto
 *  colado), só nas duas primeiras e duas últimas linhas, onde a pessoa escreve em volta do que
 *  colou: um "cancele a reunião" no meio de um e-mail colado é conteúdo, não ordem. */
export function requestLines(message: string): string {
  const lines = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length <= 4) return message;
  return [...lines.slice(0, 2), ...lines.slice(-2)].join("\n");
}

export type AssistantWriteAuthorization = {
  authorized: boolean;
  /** Por que a decisão foi essa. Vai para a telemetria (nunca para a pessoa) — é o número que
   *  separa "o classificador não viu escrita" de "viu, mas a evidência não estava no turno". */
  reason:
    | "quoted_evidence"
    | "lexical_evidence"
    | "confirmed_previous_question"
    | "no_write_intent"
    | "third_party_subject"
    | "unknown_subject"
    | "evidence_not_in_turn";
};

export type AssistantWritePolicyInput = {
  mode: "read" | "write" | "ambiguous";
  explicitWrite: boolean;
  /** Trecho do turno atual que o classificador aponta como o pedido. `undefined` = não veio. */
  writeEvidence?: string;
  /** De quem é o dado. "other" = a pessoa está falando do horário/rotina de OUTRA pessoa; escrever
   *  na conta dela por causa disso é o erro que a auditoria chamou de sujeito não representado. */
  subject?: "self" | "other" | "unknown";
  message: string;
  /** O turno anterior do Assistente, quando existir — é ele que transforma "sim" em autorização. */
  previousAssistantMessage?: string;
};

/**
 * A decisão final de escrever. Determinística: dadas as mesmas entradas, sempre a mesma resposta —
 * e nenhuma delas é "o modelo disse que pode".
 */
export function authorizeAssistantWrite(input: AssistantWritePolicyInput): AssistantWriteAuthorization {
  if (input.mode !== "write" || !input.explicitWrite) return { authorized: false, reason: "no_write_intent" };
  // O sujeito vem antes da evidência de propósito: "cadastre o horário do Ryan" TEM verbo e TEM
  // citação, e ainda assim não autoriza escrever a rotina de quem enviou como se fosse dela.
  if (input.subject === "other") return { authorized: false, reason: "third_party_subject" };
  // Sujeito desconhecido é incerteza sobre quem sofrerá a mutação, portanto fecha. O modelo pode
  // pedir esclarecimento; não pode transformar essa incerteza em escrita na conta atual.
  if (input.subject !== "self") return { authorized: false, reason: "unknown_subject" };
  // Existir no turno não basta: "GEO" também existe numa grade apenas colada. A citação precisa
  // conter o próprio pedido de alteração, cuja forma mínima é verificada pelo léxico determinístico.
  const own = requestLines(input.message);
  if (evidenceIsInTurn(own, input.writeEvidence) && lexicalWriteEvidence(input.writeEvidence!)) {
    return { authorized: true, reason: "quoted_evidence" };
  }
  // Modelo real parafraseia em vez de copiar. Uma citação que não bate, num turno que TEM verbo de
  // pedido, é falha de cópia — não ausência de pedido. Quem fica de fora é exatamente o alvo: texto
  // colado sem nada pedindo.
  if (lexicalWriteEvidence(own)) return { authorized: true, reason: "lexical_evidence" };
  if (
    isShortAffirmation(input.message) &&
    /\?\s*$/.test((input.previousAssistantMessage ?? "").trim()) &&
    lexicalWriteEvidence(input.previousAssistantMessage ?? "")
  ) {
    return { authorized: true, reason: "confirmed_previous_question" };
  }
  return { authorized: false, reason: "evidence_not_in_turn" };
}
