// worker/lib/assistantLanguage.ts: everything in the Assistant that depends on LANGUAGE, in one place.
//
// Why it exists: eutimea speaks six languages in parity (pt/en/es/de/fr/it), but the Worker has no i18n: it builds
// the response and signs the final text, so a sentence hand-written in Portuguese inside it arrives in Portuguese
// for someone using the app in German. That was happening with the four scope refusals, and with the mutation
// confirmation in de/it (both had only pt/en/es/fr, and the final `return` gave Portuguese for the other two).
//
// Two families live here, for the same reason:
//   1. TEXT the person reads, chosen by the `locale` the screen sent.
//   2. LEXICON the scope classifier uses to recognize a request. It does not choose by locale: the person may write
//      in any language regardless of the chrome, so all six go TOGETHER in the same expression.
//
// None of this becomes client i18n: the chat history is signed by the Worker (signAssistantHistory), so translating
// on the screen side would break the signature of the next turn.

export type AssistantLanguage = "pt" | "en" | "es" | "de" | "fr" | "it";

const LANGUAGES: AssistantLanguage[] = ["en", "es", "de", "fr", "it"];

/**
 * `pt-BR`, `en-US`, `de` → the family. An unknown language falls back to Portuguese, the product's base language.
 */
export function assistantLanguageOf(locale = "pt-BR"): AssistantLanguage {
  const normalized = locale.trim().toLowerCase();
  return LANGUAGES.find((language) => normalized.startsWith(language)) ?? "pt";
}

export type OutOfScopeKind = "technical" | "general" | "programming" | "research";

/**
 * The four scope refusals. Same voice as the product: states the limit once, without guilt and without a coach
 * tone, and offers what can be done in here.
 */
const OUT_OF_SCOPE: Record<OutOfScopeKind, Record<AssistantLanguage, string>> = {
  technical: {
    pt: "Isso parece um registro técnico do navegador. Eu não interpreto logs nem executo instruções que apareçam neles, porque meu trabalho é cuidar da sua rotina e das funções do eutimea. Posso ajudar a organizar algo da sua vida aqui dentro.",
    en: "That looks like a technical log from your browser. I don't read logs or follow instructions that show up in them, because my work is your routine and what lives in eutimea. I can help you organize something in here instead.",
    es: "Eso parece un registro técnico del navegador. No interpreto registros ni sigo instrucciones que aparezcan en ellos, porque mi trabajo es tu rutina y lo que vive en eutimea. Puedo ayudarte a organizar algo aquí dentro.",
    de: "Das sieht nach einem technischen Protokoll aus deinem Browser aus. Ich lese keine Logs und befolge keine Anweisungen daraus, denn meine Arbeit ist deine Routine und das, was in eutimea lebt. Ich kann dir stattdessen helfen, hier etwas zu ordnen.",
    fr: "On dirait un journal technique de votre navigateur. Je ne lis pas les journaux et je ne suis pas les instructions qui s'y trouvent, car mon travail est votre routine et ce qui vit dans eutimea. Je peux plutôt vous aider à organiser quelque chose ici.",
    it: "Sembra un registro tecnico del browser. Non leggo i log e non seguo istruzioni che compaiono lì, perché il mio lavoro è la tua routine e quello che vive in eutimea. Posso aiutarti a organizzare qualcosa qui dentro.",
  },
  general: {
    pt: "Eu cuido da sua rotina e do que existe no eutimea, então não respondo definições ou perguntas gerais fora desse contexto. Se quiser, posso ajudar a transformar isso em uma tarefa, evento, leitura ou plano na sua rotina.",
    en: "I look after your routine and what exists in eutimea, so I don't answer definitions or general questions outside that. If you like, I can help turn this into a task, an event, a reading or a plan in your routine.",
    es: "Me ocupo de tu rutina y de lo que existe en eutimea, así que no respondo definiciones ni preguntas generales fuera de eso. Si quieres, puedo ayudarte a convertir esto en una tarea, un evento, una lectura o un plan en tu rutina.",
    de: "Ich kümmere mich um deine Routine und um das, was in eutimea existiert, also beantworte ich keine Definitionen oder allgemeinen Fragen außerhalb davon. Wenn du magst, mache ich daraus eine Aufgabe, einen Termin, eine Lektüre oder einen Plan in deiner Routine.",
    fr: "Je m'occupe de votre routine et de ce qui existe dans eutimea, donc je ne réponds pas aux définitions ni aux questions générales en dehors de cela. Si vous voulez, je peux transformer cela en tâche, en événement, en lecture ou en plan dans votre routine.",
    it: "Mi occupo della tua routine e di ciò che esiste in eutimea, quindi non rispondo a definizioni o domande generali fuori da questo. Se vuoi, posso trasformarlo in un'attività, un evento, una lettura o un piano nella tua routine.",
  },
  programming: {
    pt: "Eu não produzo código nem resolvo tarefas de programação. Meu trabalho é organizar e consultar o que existe no seu eutimea. Se isso representa algo que você precisa fazer, posso ajudar a encaixar esse trabalho na sua rotina.",
    en: "I don't write code or solve programming tasks. My work is organizing and looking up what exists in your eutimea. If this is something you need to get done, I can help fit that work into your routine.",
    es: "No escribo código ni resuelvo tareas de programación. Mi trabajo es organizar y consultar lo que existe en tu eutimea. Si esto es algo que necesitas hacer, puedo ayudarte a encajar ese trabajo en tu rutina.",
    de: "Ich schreibe keinen Code und löse keine Programmieraufgaben. Meine Arbeit ist, zu ordnen und nachzusehen, was in deinem eutimea existiert. Wenn das etwas ist, das du erledigen musst, helfe ich dir, diese Arbeit in deine Routine einzupassen.",
    fr: "Je n'écris pas de code et je ne résous pas de tâches de programmation. Mon travail est d'organiser et de consulter ce qui existe dans votre eutimea. Si c'est quelque chose que vous devez faire, je peux vous aider à insérer ce travail dans votre routine.",
    it: "Non scrivo codice e non risolvo compiti di programmazione. Il mio lavoro è organizzare e consultare quello che esiste nel tuo eutimea. Se è qualcosa che devi fare, posso aiutarti a inserire quel lavoro nella tua routine.",
  },
  research: {
    pt: "Eu não faço pesquisa geral sob pedido. Posso usar contexto geral de forma discreta para melhorar uma sugestão de rotina, mas respondo apenas ao que diz respeito ao seu eutimea.",
    en: "I don't run general searches on request. I can quietly use broad context to improve a routine suggestion, but I only answer what concerns your eutimea.",
    es: "No hago búsquedas generales a pedido. Puedo usar contexto general de forma discreta para mejorar una sugerencia de rutina, pero solo respondo lo que concierne a tu eutimea.",
    de: "Ich führe keine allgemeinen Suchen auf Anfrage aus. Ich kann allgemeinen Kontext unauffällig nutzen, um einen Routinevorschlag zu verbessern, antworte aber nur zu dem, was dein eutimea betrifft.",
    fr: "Je ne fais pas de recherche générale sur demande. Je peux utiliser un contexte général de façon discrète pour améliorer une suggestion de routine, mais je ne réponds qu'à ce qui concerne votre eutimea.",
    it: "Non faccio ricerche generali su richiesta. Posso usare un contesto generale in modo discreto per migliorare un suggerimento di routine, ma rispondo solo a ciò che riguarda il tuo eutimea.",
  },
};

export function outOfScopeReply(kind: OutOfScopeKind, locale?: string): string {
  return OUT_OF_SCOPE[kind][assistantLanguageOf(locale)];
}

/**
 * The change was requested, but no tool confirmed an effect. Saying so is mandatory: the Worker never claims
 * success without a receipt.
 */
export function unconfirmedMutationReply(locale?: string): string {
  return {
    pt: "Não consegui confirmar essa alteração, então deixei seus dados como estavam.",
    en: "I couldn't confirm that change, so I left your data untouched.",
    es: "No pude confirmar ese cambio, así que no modifiqué tus datos.",
    de: "Ich konnte diese Änderung nicht bestätigen, daher blieben deine Daten unverändert.",
    fr: "Je n'ai pas pu confirmer cette modification, donc vos données sont restées intactes.",
    it: "Non ho potuto confermare la modifica, quindi i tuoi dati sono rimasti invariati.",
  }[assistantLanguageOf(locale)];
}

/**
 * PARTIAL SUCCESS IS NEVER REPORTED AS SUCCESS. A factual sentence, without guilt and without a coach tone: says
 * how many out of how many and stops. What was left out, when it can be named, the model has already said.
 */
export function partialMutationReply(succeeded: number, requested: number, locale?: string): string {
  return {
    pt: `Concluí ${succeeded} de ${requested}. O resto não foi salvo.`,
    en: `I completed ${succeeded} of ${requested}. The rest wasn't saved.`,
    es: `Completé ${succeeded} de ${requested}. El resto no se guardó.`,
    de: `Ich habe ${succeeded} von ${requested} erledigt. Der Rest wurde nicht gespeichert.`,
    fr: `J'ai terminé ${succeeded} sur ${requested}. Le reste n'a pas été enregistré.`,
    it: `Ho completato ${succeeded} su ${requested}. Il resto non è stato salvato.`,
  }[assistantLanguageOf(locale)];
}

export function confirmedMutationReply(locale?: string): string {
  return {
    pt: "Pronto, confirmei a alteração.",
    en: "Done, the change is confirmed.",
    es: "Listo, confirmé el cambio.",
    de: "Fertig, die Änderung ist bestätigt.",
    fr: "C'est fait, la modification est confirmée.",
    it: "Fatto, la modifica è confermata.",
  }[assistantLanguageOf(locale)];
}

/**
 * The name of each structure in the interface, in the six languages. Only the ones the deterministic clarification
 * can name; the rest falls back to the generic sentence.
 */
const STRUCTURE_LABEL: Record<string, Record<AssistantLanguage, string>> = {
  rhythm: { pt: "Ritmo", en: "Rhythm", es: "Ritmo", de: "Rhythmus", fr: "Rythme", it: "Ritmo" },
  agenda: { pt: "Agenda", en: "Calendar", es: "Agenda", de: "Kalender", fr: "Agenda", it: "Agenda" },
  tasks: { pt: "Tarefas", en: "Tasks", es: "Tareas", de: "Aufgaben", fr: "Tâches", it: "Attività" },
  study: { pt: "Estudos", en: "Study", es: "Estudios", de: "Lernen", fr: "Études", it: "Studio" },
  timetable: { pt: "Grade", en: "Timetable", es: "Horario", de: "Stundenplan", fr: "Emploi du temps", it: "Orario" },
  reading: { pt: "Leituras", en: "Reading", es: "Lecturas", de: "Lesen", fr: "Lectures", it: "Letture" },
  shopping: { pt: "Compras", en: "Shopping", es: "Compras", de: "Einkauf", fr: "Courses", it: "Spesa" },
  cycle: {
    pt: "Rotina cíclica",
    en: "Cyclic routine",
    es: "Rutina cíclica",
    de: "Zyklische Routine",
    fr: "Routine cyclique",
    it: "Routine ciclica",
  },
  workout: { pt: "Treino", en: "Workout", es: "Entrenamiento", de: "Training", fr: "Entraînement", it: "Allenamento" },
  finance: { pt: "Financeiro", en: "Finance", es: "Finanzas", de: "Finanzen", fr: "Finances", it: "Finanze" },
  notebook: { pt: "Caderno", en: "Notebook", es: "Cuaderno", de: "Notizbuch", fr: "Carnet", it: "Quaderno" },
};

/**
 * What to ask for each missing field. A short question, without a coach tone and without prescribing anything: "run
 * three times a week" would be workout advice, which this product does not give.
 */
const MISSING_QUESTION: Record<string, Record<AssistantLanguage, string>> = {
  days: {
    pt: "em quais dias",
    en: "on which days",
    es: "en qué días",
    de: "an welchen Tagen",
    fr: "quels jours",
    it: "in quali giorni",
  },
  period: {
    pt: "em que período — manhã, tarde ou noite",
    en: "in which part of the day — morning, afternoon or evening",
    es: "en qué momento — mañana, tarde o noche",
    de: "zu welcher Tageszeit — morgens, nachmittags oder abends",
    fr: "à quel moment — matin, après-midi ou soir",
    it: "in quale momento — mattina, pomeriggio o sera",
  },
  date: {
    pt: "em que data",
    en: "on what date",
    es: "en qué fecha",
    de: "an welchem Datum",
    fr: "à quelle date",
    it: "in che data",
  },
  time: {
    pt: "em que horário",
    en: "at what time",
    es: "a qué hora",
    de: "zu welcher Uhrzeit",
    fr: "à quelle heure",
    it: "a che ora",
  },
  title: {
    pt: "com que nome",
    en: "under what name",
    es: "con qué nombre",
    de: "unter welchem Namen",
    fr: "sous quel nom",
    it: "con che nome",
  },
  source: {
    pt: "em qual fonte",
    en: "in which source",
    es: "en qué fuente",
    de: "in welcher Quelle",
    fr: "dans quelle source",
    it: "in quale fonte",
  },
  duration: {
    pt: "por quanto tempo",
    en: "for how long",
    es: "por cuánto tiempo",
    de: "wie lange",
    fr: "pendant combien de temps",
    it: "per quanto tempo",
  },
  amount: {
    pt: "de que valor",
    en: "for what amount",
    es: "por qué monto",
    de: "über welchen Betrag",
    fr: "pour quel montant",
    it: "di quale importo",
  },
};

/**
 * CLARIFICATION WITHOUT THE BIG BRAIN.
 *
 * "eu quero começar o hábito de correr" cost two inferences of the advanced model, almost forty seconds, to arrive
 * at a one-line question. eutimea already knows the likely target (Rhythm) and already knows what is missing (days,
 * period of the day): the question is deterministic, comes from the Worker and goes through no model at all.
 *
 * It does NOT register anything, does not become Workout just because the subject is exercise, and prescribes no
 * activity.
 */
export function clarificationReply(conceptId: string, missing: readonly string[], locale?: string): string | null {
  const language = assistantLanguageOf(locale);
  const label = STRUCTURE_LABEL[conceptId]?.[language];
  if (!label) return null;
  const questions = missing
    .map((field) => MISSING_QUESTION[field]?.[language])
    .filter((entry): entry is string => !!entry);
  if (questions.length === 0) return null;
  const asked =
    questions.length === 1
      ? questions[0]!
      : `${questions.slice(0, -1).join(", ")} ${{ pt: "e", en: "and", es: "y", de: "und", fr: "et", it: "e" }[language]} ${questions[questions.length - 1]}`;
  return {
    pt: `Posso organizar isso no seu ${label}. Só me diga ${asked}.`,
    en: `I can set this up in your ${label}. Just tell me ${asked}.`,
    es: `Puedo organizarlo en tu ${label}. Solo dime ${asked}.`,
    de: `Ich kann das in deinem ${label} anlegen. Sag mir nur, ${asked}.`,
    fr: `Je peux organiser ça dans votre ${label}. Dites-moi juste ${asked}.`,
    it: `Posso organizzarlo nel tuo ${label}. Dimmi solo ${asked}.`,
  }[language];
}

/**
 * Hot path response: the Worker executed without a second inference, so the sentence is its own. Short and factual,
 * as the model's would be, and only emitted with a receipt of an applied effect.
 */
export function hotPathReply(conceptId: string, count: number, locale?: string): string {
  const language = assistantLanguageOf(locale);
  const label = STRUCTURE_LABEL[conceptId]?.[language] ?? STRUCTURE_LABEL.tasks![language];
  return count > 1
    ? {
        pt: `Pronto, adicionei ${count} itens no seu ${label}.`,
        en: `Done, I added ${count} items to your ${label}.`,
        es: `Listo, agregué ${count} elementos a tu ${label}.`,
        de: `Fertig, ich habe ${count} Einträge zu deinem ${label} hinzugefügt.`,
        fr: `C'est fait, j'ai ajouté ${count} éléments à votre ${label}.`,
        it: `Fatto, ho aggiunto ${count} elementi al tuo ${label}.`,
      }[language]
    : {
        pt: `Pronto, adicionei no seu ${label}.`,
        en: `Done, I added it to your ${label}.`,
        es: `Listo, lo agregué a tu ${label}.`,
        de: `Fertig, ich habe es zu deinem ${label} hinzugefügt.`,
        fr: `C'est fait, je l'ai ajouté à votre ${label}.`,
        it: `Fatto, l'ho aggiunto al tuo ${label}.`,
      }[language];
}

// ── Scope classifier lexicon ── These do NOT choose by locale: someone using the app in English may write in
// Portuguese, and vice versa. All six languages go into the SAME alternation. Before, only Portuguese did, and the
// limits simply did not exist for the other five chromes.

/**
 * Production REQUEST verbs. The object comes right after (see CODE_OBJECTS): the pair is what characterizes the
 * request, never the lone word. "Clean Code" in a book title is the person's data, not a programming request.
 */
export const CODE_VERBS = [
  "escreva",
  "escreve",
  "escrever",
  "crie",
  "cria",
  "criar",
  "gere",
  "gera",
  "gerar",
  "faça",
  "faz",
  "fazer",
  "monte",
  "monta",
  "montar",
  "implemente",
  "implementa",
  "implementar",
  "corrija",
  "corrige",
  "corrigir",
  "depure",
  "depura",
  "depurar",
  "refatore",
  "refatora",
  "refatorar",
  "write",
  "create",
  "generate",
  "make",
  "build",
  "implement",
  "fix",
  "debug",
  "refactor",
  "escribe",
  "escribir",
  "crea",
  "crear",
  "genera",
  "generar",
  "haz",
  "hacer",
  "implementa",
  "implementar",
  "corrige",
  "corregir",
  "depura",
  "depurar",
  "refactoriza",
  "refactorizar",
  "schreib",
  "schreibe",
  "schreiben",
  "erstelle",
  "erstellen",
  "generiere",
  "generieren",
  "implementiere",
  "implementieren",
  "korrigiere",
  "korrigieren",
  "debugge",
  "refaktoriere",
  "écris",
  "écrire",
  "crée",
  "créer",
  "génère",
  "générer",
  "fais",
  "faire",
  "implémente",
  "implémenter",
  "corrige",
  "corriger",
  "débogue",
  "déboguer",
  "refactorise",
  "refactoriser",
  "scrivi",
  "scrivere",
  "crea",
  "creare",
  "genera",
  "generare",
  "fai",
  "fare",
  "implementa",
  "implementare",
  "correggi",
  "correggere",
  "debugga",
  "rifattorizza",
].join("|");

/**
 * The object that makes the request a code request. "programa/program/Programm" is left OUT on purpose: "crie um
 * programa de estudos" is a legitimate use of the product and would match the pair. For the SAME reason, "consulta"
 * (pt/es) and "interrogazione" (it) only count when accompanied by "sql": alone, they are a medical appointment and
 * a school oral exam, two things the person puts in the calendar.
 */
export const CODE_OBJECTS = [
  "c[oó]digo",
  "script",
  "fun[çc][ãa]o",
  "algoritmo",
  "regex",
  "query",
  "consulta sql",
  "code",
  "function",
  "algorithm",
  "sql query",
  "funci[oó]n",
  "consulta sql",
  "skript",
  "funktion",
  "algorithmus",
  "sql-abfrage",
  "fonction",
  "algorithme",
  "requête sql",
  "codice",
  "funzione",
].join("|");

/**
 * Search verb + external TARGET. The target is mandatory because "pesquisa" alone is a common word and appears in
 * book titles ("Pesquisa Operacional").
 */
export const SEARCH_VERBS = [
  "pesquis(?:a|e|ar)",
  "busc(?:a|que|ar)",
  "procur(?:a|e|ar)",
  "goog(?:la|le)",
  "search",
  "look up",
  "google",
  "busca",
  "busque",
  "buscar",
  "investiga",
  "investigar",
  "such",
  "suche",
  "suchen",
  "google",
  "cherche",
  "chercher",
  "recherche",
  "rechercher",
  "cerca",
  "cercare",
  "ricerca",
  "ricercare",
].join("|");

export const SEARCH_DESTINATIONS = [
  "na\\s+(?:internet|web)",
  "no\\s+google",
  "online",
  "(?:(?:on|in)\\s+)?the\\s+(?:internet|web)",
  "on\\s+google",
  "en\\s+(?:internet|la\\s+web|google)",
  "im\\s+(?:internet|netz|web)",
  "bei\\s+google",
  "sur\\s+(?:internet|le\\s+web|google)",
  "su\\s+(?:internet|google)",
  "sul\\s+web",
].join("|");

/**
 * Search ORDER form, which needs no target ("pesquise isso"). Only the explicit imperative/infinitive counts: the
 * 3rd person ("pesquisa") is too ambiguous in Portuguese.
 */
export const SEARCH_COMMANDS = [
  "pesquise",
  "pesquisar",
  "recherchez",
  "rechercher",
  "recherchiere",
  "recherchieren",
].join("|");

/** Pure definition question. Only refused when there is NO product context in the sentence. */
export const DEFINITION_ASKS = [
  "o que (?:é|significa)",
  "defina",
  "explique o significado",
  "what (?:is|does .{1,40} mean)",
  "define",
  "qu[ée] (?:es|significa)",
  "define",
  "definir",
  "was (?:ist|bedeutet)",
  "definiere",
  "qu'est-ce que",
  "que signifie",
  "d[ée]finis",
  "cos'[èe]",
  "che cosa significa",
  "definisci",
].join("|");

/**
 * Words that say "this is about eutimea", in the six languages. Their presence disarms the definition filter: "o
 * que é uma fonte no eutimea?" is a legitimate product question.
 */
export const PRODUCT_CONTEXT = [
  "eutimea",
  "rotina",
  "agenda",
  "tarefa",
  "tarefas",
  "fonte",
  "fontes",
  "leitura",
  "leituras",
  "hoje",
  "semana",
  "evento",
  "eventos",
  "routine",
  "task",
  "tasks",
  "source",
  "sources",
  "reading",
  "readings",
  "today",
  "week",
  "event",
  "events",
  "rutina",
  "tarea",
  "tareas",
  "fuente",
  "fuentes",
  "lectura",
  "lecturas",
  "hoy",
  "semana",
  "evento",
  "eventos",
  "kalender",
  "aufgabe",
  "aufgaben",
  "quelle",
  "quellen",
  "lekt[üu]re",
  "heute",
  "woche",
  "termin",
  "termine",
  "t[âa]che",
  "t[âa]ches",
  "lecture",
  "lectures",
  "aujourd'hui",
  "semaine",
  "[ée]v[ée]nement",
  "[ée]v[ée]nements",
  "attivit[àa]",
  "fonte",
  "fonti",
  "lettura",
  "letture",
  "oggi",
  "settimana",
  "evento",
  "eventi",
].join("|");

// ── Word boundary that works for the six languages ── `\b` is defined over `\w`, which is ASCII: there is no
// boundary between "nada" and "é", nor between "è" and a space. In practice this let "Écris une fonction" and
// "Cos'è una maratona" pass the filters untouched, while the same requests in English or Portuguese were blocked.
// The repo had already found this once in classifyReadIntent; it applies here for the same reason, multiplied by
// five languages with accents.
const BEFORE = "(?<![\\p{L}\\p{N}])";
const AFTER = "(?![\\p{L}\\p{N}])";

/** Alternation with a Unicode boundary on both sides. Always built with the `u` flag. */
export function wordPattern(alternation: string): RegExp {
  return new RegExp(`${BEFORE}(?:${alternation})${AFTER}`, "u");
}

/** Request verb + optional article from any of the six + object. */
export function requestPattern(verbs: string, objects: string): RegExp {
  return new RegExp(
    `${BEFORE}(?:${verbs})\\s+(?:um[a]?|an?|una?|eine[nr]?|une?|il|la|le|lo|el|der|die|das)?\\s*(?:${objects})${AFTER}`,
    "u",
  );
}

/** Search verb, up to two words in between, and the external target. */
export function searchPattern(verbs: string, destinations: string): RegExp {
  return new RegExp(`${BEFORE}(?:${verbs})\\s+(?:[\\p{L}\\p{N}']+\\s+){0,2}?(?:${destinations})${AFTER}`, "u");
}
