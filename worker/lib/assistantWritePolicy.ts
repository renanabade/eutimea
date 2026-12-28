// worker/lib/assistantWritePolicy.ts: THE WORKER IS WHAT AUTHORIZES THE WRITE.
//
// Before this, mutation authorization was, in practice, a field of the JSON the model itself returned: `mode ===
// "write" && explicit_write`. The classifier is good at that, but the architectural consequence is that a sentence
// that merely CONTAINS a structure (a pasted timetable, someone else's schedule, imported text) could be read as an
// order to persist. And "pasted content is not an order" is precisely the boundary the product cannot get wrong.
//
// What changes: the model still INTERPRETS (which models do well) and now has to show the EVIDENCE: the excerpt of
// the current turn that constitutes the request. The Worker does not redo the semantics with regex; it checks three
// deterministic things:
//
//   1. the evidence EXISTS in the current turn (not invented, not taken from history, not taken from inside pasted
//      content being treated as an instruction);
//   2. the SUBJECT of the request is the person themselves: "Ryan's schedule" does not authorize writing to the
//      sender's account;
//   3. when there is no evidence, there is a CONFIRMATION path: a short affirmative answer to a question the
//      Assistant itself asked in the previous turn.
//
// The affirmation and mutation-verb lexicons cover the SIX languages at once (same reason as
// worker/lib/assistantLanguage.ts): the person writes in whatever language they want, regardless of the screen.

/**
 * Normalization for COMPARING text, never for storing. Strips accents, case and punctuation so a correct quote is
 * not rejected over a comma or capital letter, but still requires the SAME words, in the same order, within the
 * current turn.
 */
export function normalizeForEvidence(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Is the quote real? A substring of the normalized message. A quote that is empty, a single irrelevant word or
 * absent from the turn does not count: the goal is to prove the request is in the text the person just wrote.
 */
export function evidenceIsInTurn(message: string, quote: string | undefined): boolean {
  if (!quote) return false;
  const needle = normalizeForEvidence(quote);
  if (needle.length < 3) return false;
  return normalizeForEvidence(message).includes(needle);
}

/**
 * Change-request verbs in the six languages. This is NOT the gate: it is the safety net for the day the classifier
 * returns the classification without the quote (model swapped, truncated response). Without it, a provider omission
 * would lock writing for the whole product.
 */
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
  // "par(?:e|ar)" and NOT "par(?:a|e|ar)": "para" is a preposition in almost every Portuguese sentence, and a verb
  // that matches a preposition turns the lexicon into a yes for everything.
  "par(?:e|ar)",
  "tir(?:a|e|ar)",
  "antecip(?:a|e|ar)",
  "reagend(?:a|e|ar)",
  "termin(?:a|e|ar)",
  "complet(?:a|e|ar)",
  // ORGANIZING is a write request, and it was missing: "organiza meu semestre" is the sentence for the whole
  // academic journey, and without this verb the package reached the capability and died in `evidence_not_in_turn`:
  // the Assistant answered without saving anything.
  "organiz(?:a|e|ar)",
  "cadastr(?:a|e|ar)",
  "monta(?:r)?",
  "mont(?:e)?",
  "estrutur(?:a|e|ar)",
  "preench(?:a|e|er)",
  "arquiv(?:e|a|ar)",
  "desarquiv(?:e|a|ar)",
  "limp(?:a|e|ar|eza)",
  // Asking the Assistant to DO what is at stake is also a request: "preciso muito que faça", "faz a limpeza",
  // "continua", "resolve isso". Imperative/subjunctive only: "faço"/"fazer" show up in questions ("o que eu faço?",
  // "como fazer?").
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

/**
 * Evidence of a request in the text itself, for when the quote did not come. Runs on the normalized text (no
 * accents), which is why the lexicon above is also written without accents.
 */
export function lexicalWriteEvidence(message: string): boolean {
  return MUTATION_VERB_PATTERN.test(normalizeForEvidence(message));
}

/**
 * Short affirmations in the six languages. They count as authorization only when they answer a question the
 * Assistant itself asked, never on their own.
 */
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

/**
 * Where the person's own request can be. In a short message, anywhere in it. In a long one (pasted text), only in
 * the first two and last two lines, where the person writes around what they pasted: a "cancel the meeting" in the
 * middle of a pasted email is content, not an order.
 */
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
  /**
   * Why the decision was what it was. Goes to telemetry (never to the person): it is the number that separates "the
   * classifier saw no write" from "it saw one, but the evidence was not in the turn".
   */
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
  /** Excerpt of the current turn that the classifier points to as the request. `undefined` = it did not come. */
  writeEvidence?: string;
  /**
   * Whose data it is. "other" = the person is talking about SOMEONE ELSE's schedule/routine; writing to their
   * account because of that is the unrepresented-subject error.
   */
  subject?: "self" | "other" | "unknown";
  message: string;
  /** The Assistant's previous turn, when there is one: it is what turns "yes" into authorization. */
  previousAssistantMessage?: string;
};

/**
 * The final decision to write. Deterministic: given the same inputs, always the same answer, and none of them is
 * "the model said it can".
 */
export function authorizeAssistantWrite(input: AssistantWritePolicyInput): AssistantWriteAuthorization {
  if (input.mode !== "write" || !input.explicitWrite) return { authorized: false, reason: "no_write_intent" };
  // The subject comes before the evidence on purpose: "cadastre o horário do Ryan" HAS a verb and HAS a quote, and
  // still does not authorize writing that routine as if it were the sender's.
  if (input.subject === "other") return { authorized: false, reason: "third_party_subject" };
  // An unknown subject means uncertainty about who will receive the mutation, so it fails closed. The model may ask
  // for clarification; it cannot turn that uncertainty into a write on the current account.
  if (input.subject !== "self") return { authorized: false, reason: "unknown_subject" };
  // Existing in the turn is not enough: "GEO" also exists in a merely pasted timetable. The quote must contain the
  // change request itself, whose minimal form is verified by the deterministic lexicon.
  const own = requestLines(input.message);
  if (evidenceIsInTurn(own, input.writeEvidence) && lexicalWriteEvidence(input.writeEvidence!)) {
    return { authorized: true, reason: "quoted_evidence" };
  }
  // A real model paraphrases instead of copying. A quote that does not match, in a turn that HAS a request verb, is
  // a copying failure, not the absence of a request. What stays out is exactly the target: pasted text with nothing
  // asking.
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
