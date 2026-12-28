// shared/templates.ts: TEMPLATES as the SOURCE OF TRUTH (shared by worker+client).
//
// A template describes the SKELETON of a source: type and config. It serves the "create source from template"
// gallery (ARCHITECTURE §4–5). Onboarding creates the user's own rhythm.
//
// SEED DATA POLICY (CRITERIOS §6, 2026-07-08): gallery sources are born EMPTY, with no "stranger's routine"
// anchored to the user's dates (Calculus/Physics + exam, balcony/meal prep, Rice, books in pt). Each screen has an
// empty state that TEACHES the path and creates right there (D15), with no seeded data in the account. A
// date-anchored example NEVER leaks into Today on day 0. The default `title` below is only a FALLBACK (pt): the
// client resolves the title in the user's language at creation time and freezes it (D17, CONTRACTS §8), never
// re-translated afterwards.
//
// All DATA text here is verbatim (pt) and never goes through i18n (CONTRACTS §8). Only the gallery (UI labels) is
// translated on the client.

import type { SourceType } from "./types";
import { isoDate } from "./occurrence";

/** A book inside a reading module: [title, author, optional?]. */
export type TemplateBook = [string, string, boolean?];

/** A shelf module (Lore style): topic + shelf tags + books. */
export interface ReadingModule {
  num: number;
  topic: string;
  shelves: string[]; // ids in config.shelves
  books: TemplateBook[];
}

export interface TemplateItem {
  title: string;
  kind?: string;
  payload?: Record<string, unknown>;
}

export interface Template {
  id: string;
  group: TemplateGroup;
  type: SourceType;
  title: string; // default source title (user data)
  // icon: NULL by the zero-emoji policy. The UI resolves the icon by `type` via <SourceIcon/>: no emoji goes to the
  // database. Kept optional only for compatibility.
  icon?: string | null;
  color?: string;
  /** short explanatory text, shown on the gallery card (data, pt). */
  blurb: string;
  config?: Record<string, unknown>;
  items?: TemplateItem[];
  // --- reading shelf specials ("shelf" layout) ---
  shelves?: { id: string; label: string }[];
  /** section header that precedes the key-number module. */
  sections?: Record<string, string>;
  modules?: ReadingModule[];
}

export type TemplateGroup = "study" | "reading" | "routine" | "tasks" | "home" | "now" | "fitness" | "shopping";

// History: chronological reading (the "Lore" of firelink): 48 modules, 6 shelves.

const HISTORIA_SHELVES = [
  { id: "y1", label: "Método e origens" },
  { id: "y2", label: "Antigo e medieval" },
  { id: "y3", label: "Modernidade" },
  { id: "y4", label: "Século XIX" },
  { id: "y5", label: "XX–XXI" },
  { id: "brasil", label: "Brasil" },
];

const HISTORIA_SECTIONS: Record<string, string> = {
  "1": "Método, historiografia e origens",
  "7": "Mundo antigo e medieval",
  "16": "Modernidade, Atlântico e impérios",
  "24": "Século XIX e Brasil imperial",
  "33": "Séculos XX–XXI",
  "47": "Clássicos brasileiros e síntese",
};

const HISTORIA_MODULES: ReadingModule[] = [
  {
    num: 1,
    topic: "Ofício do historiador",
    shelves: ["y1"],
    books: [
      ["Apologia da História", "Marc Bloch"],
      ["Em defesa da história", "Richard J. Evans", true],
    ],
  },
  {
    num: 2,
    topic: "História global como método",
    shelves: ["y1"],
    books: [["What Is Global History?", "Sebastian Conrad"]],
  },
  {
    num: 3,
    topic: "Big History: cosmos, vida, humanidade",
    shelves: ["y1"],
    books: [["Maps of Time", "David Christian"]],
  },
  {
    num: 4,
    topic: "Gênero como categoria histórica",
    shelves: ["y1"],
    books: [["Gender and the Politics of History", "Joan Wallach Scott"]],
  },
  {
    num: 5,
    topic: "Pré-história, arqueologia e genética",
    shelves: ["y1"],
    books: [
      ["After the Ice", "Steven Mithen"],
      ["Who We Are and How We Got Here", "David Reich"],
    ],
  },
  {
    num: 6,
    topic: "Agricultura, Estado e desigualdade",
    shelves: ["y1"],
    books: [["Against the Grain", "James C. Scott"]],
  },
  {
    num: 7,
    topic: "Mesopotâmia e Egito",
    shelves: ["y2"],
    books: [
      ["A History of the Ancient Near East", "Marc Van De Mieroop"],
      ["The Rise and Fall of Ancient Egypt", "Toby Wilkinson"],
    ],
  },
  {
    num: 8,
    topic: "Índia e China antigas",
    shelves: ["y2"],
    books: [
      ["Early India", "Romila Thapar"],
      ["The Early Chinese Empires: Qin and Han", "Mark Edward Lewis"],
    ],
  },
  {
    num: 9,
    topic: "Grécia e Roma",
    shelves: ["y2"],
    books: [
      ["Greece in the Making", "Robin Osborne"],
      ["SPQR", "Mary Beard"],
    ],
  },
  {
    num: 10,
    topic: "Antiguidade tardia, cristianismo, clima e doença",
    shelves: ["y2"],
    books: [
      ["The World of Late Antiquity", "Peter Brown"],
      ["The Fate of Rome", "Kyle Harper"],
    ],
  },
  { num: 11, topic: "Mundo islâmico", shelves: ["y2"], books: [["A History of Islamic Societies", "Ira M. Lapidus"]] },
  { num: 12, topic: "Europa medieval", shelves: ["y2"], books: [["Medieval Europe", "Chris Wickham"]] },
  {
    num: 13,
    topic: "Rotas da seda e império mongol",
    shelves: ["y2"],
    books: [
      ["The Silk Road: A New History", "Valerie Hansen"],
      ["The Mongols", "David Morgan"],
    ],
  },
  { num: 14, topic: "África pré-moderna", shelves: ["y2"], books: [["African Dominion", "Michael A. Gomez"]] },
  {
    num: 15,
    topic: "Américas antes de 1492",
    shelves: ["y2"],
    books: [
      ["1491", "Charles C. Mann"],
      ["Fifth Sun: A New History of the Aztecs", "Camilla Townsend"],
    ],
  },
  {
    num: 16,
    topic: "Sistema mundial antes da hegemonia europeia",
    shelves: ["y3"],
    books: [["Before European Hegemony", "Janet L. Abu-Lughod"]],
  },
  {
    num: 17,
    topic: "Expansões atlânticas e impérios ibéricos",
    shelves: ["y3", "brasil"],
    books: [
      ["Empires of the Atlantic World", "J. H. Elliott"],
      ["The Portuguese Seaborne Empire", "Charles R. Boxer"],
    ],
  },
  {
    num: 18,
    topic: "Brasil indígena e formação colonial atlântica",
    shelves: ["y3", "brasil"],
    books: [
      ["Os índios na história do Brasil", "Maria Regina Celestino de Almeida"],
      ["O trato dos viventes", "Luiz Felipe de Alencastro"],
    ],
  },
  {
    num: 19,
    topic: "Escravidão atlântica",
    shelves: ["y3", "brasil"],
    books: [
      ["Africa and Africans in the Making of the Atlantic World", "John Thornton"],
      ["Em costas negras", "Manolo Florentino"],
    ],
  },
  {
    num: 20,
    topic: "História ambiental do Brasil",
    shelves: ["y3", "brasil"],
    books: [["A ferro e fogo", "Warren Dean"]],
  },
  {
    num: 21,
    topic: "Impérios islâmicos e Ásia moderna",
    shelves: ["y3"],
    books: [["The Muslim Empires of the Ottomans, Safavids, and Mughals", "Stephen F. Dale"]],
  },
  {
    num: 22,
    topic: "Europa moderna: Reforma e ciência",
    shelves: ["y3"],
    books: [
      ["The Reformation", "Diarmaid MacCulloch"],
      ["The Scientific Revolution", "Steven Shapin"],
    ],
  },
  {
    num: 23,
    topic: "Comércio, capitalismo e Grande Divergência",
    shelves: ["y3"],
    books: [
      ["The World That Trade Created", "Pomeranz & Topik"],
      ["The Great Divergence", "Kenneth Pomeranz"],
    ],
  },
  {
    num: 24,
    topic: "Revoluções atlânticas e independências",
    shelves: ["y4", "brasil"],
    books: [
      ["A Era das Revoluções", "Eric Hobsbawm"],
      ["Avengers of the New World", "Laurent Dubois"],
      ["A independência do Brasil e a experiência hispano-americana", "João Paulo G. Pimenta"],
    ],
  },
  {
    num: 25,
    topic: "Império do Brasil",
    shelves: ["y4", "brasil"],
    books: [
      ["As barbas do imperador", "Lilia Moritz Schwarcz"],
      ["A construção da ordem / Teatro de sombras", "José Murilo de Carvalho"],
    ],
  },
  {
    num: 26,
    topic: "Século XIX global",
    shelves: ["y4"],
    books: [["The Transformation of the World", "Jürgen Osterhammel"]],
  },
  {
    num: 27,
    topic: "Estados Unidos: escravidão, guerra civil e império",
    shelves: ["y4"],
    books: [
      ["These Truths: A History of the United States", "Jill Lepore"],
      ["The Half Has Never Been Told", "Edward Baptist"],
    ],
  },
  {
    num: 28,
    topic: "Japão moderno",
    shelves: ["y4"],
    books: [
      ["A Modern History of Japan", "Andrew Gordon"],
      ["Embracing Defeat", "John W. Dower"],
    ],
  },
  {
    num: 29,
    topic: "Impérios, nações e imaginação política",
    shelves: ["y4"],
    books: [
      ["Empires in World History", "Burbank & Cooper"],
      ["Imagined Communities", "Benedict Anderson"],
    ],
  },
  {
    num: 30,
    topic: "Industrialização, classe e capitalismo global",
    shelves: ["y4"],
    books: [
      ["The Making of the English Working Class", "E. P. Thompson"],
      ["Empire of Cotton", "Sven Beckert"],
    ],
  },
  {
    num: 31,
    topic: "Brasil escravista tardio, abolição e Guerra do Paraguai",
    shelves: ["y4", "brasil"],
    books: [
      ["Visões da liberdade", "Sidney Chalhoub"],
      ["Flores, votos e balas", "Angela Alonso"],
      ["Maldita Guerra", "Francisco Doratioto"],
    ],
  },
  {
    num: 32,
    topic: "América Latina republicana",
    shelves: ["y4"],
    books: [
      ["Born in Blood and Fire", "John Charles Chasteen"],
      ["The Contemporary History of Latin America", "Tulio Halperin Donghi"],
    ],
  },
  {
    num: 33,
    topic: "Primeira Guerra Mundial e ordem de 1919",
    shelves: ["y5"],
    books: [
      ["The Sleepwalkers", "Christopher Clark"],
      ["The Deluge", "Adam Tooze"],
    ],
  },
  {
    num: 34,
    topic: "Revolução Russa e experiência soviética",
    shelves: ["y5"],
    books: [
      ["The Russian Revolution", "Sheila Fitzpatrick"],
      ["The Soviet Experiment", "Ronald Grigor Suny"],
    ],
  },
  {
    num: 35,
    topic: "Fascismo, Segunda Guerra e Holocausto",
    shelves: ["y5"],
    books: [
      ["The Anatomy of Fascism", "Robert O. Paxton"],
      ["Blood and Ruins", "Richard Overy"],
      ["Ordinary Men", "Christopher R. Browning"],
    ],
  },
  {
    num: 36,
    topic: "Brasil: Primeira República, 1930 e Vargas",
    shelves: ["y5", "brasil"],
    books: [
      ["Os bestializados", "José Murilo de Carvalho"],
      ["A Revolução de 1930", "Boris Fausto"],
    ],
  },
  {
    num: 37,
    topic: "Descolonização e Guerra Fria global",
    shelves: ["y5"],
    books: [
      ["The Global Cold War", "Odd Arne Westad"],
      ["Africa Since 1940", "Frederick Cooper"],
    ],
  },
  {
    num: 38,
    topic: "Sudeste Asiático moderno",
    shelves: ["y5"],
    books: [
      ["Strange Parallels, vol. 1", "Victor Lieberman"],
      ["Vietnam: A New History", "Christopher Goscha"],
    ],
  },
  { num: 39, topic: "China moderna", shelves: ["y5"], books: [["The Search for Modern China", "Jonathan D. Spence"]] },
  {
    num: 40,
    topic: "Sul da Ásia e Oriente Médio modernos",
    shelves: ["y5"],
    books: [
      ["Modern South Asia", "Bose & Jalal"],
      ["The Arabs: A History", "Eugene Rogan"],
    ],
  },
  {
    num: 41,
    topic: "América Latina na Guerra Fria",
    shelves: ["y5"],
    books: [["Latin America's Cold War", "Hal Brands"]],
  },
  {
    num: 42,
    topic: "Brasil: ditadura e redemocratização",
    shelves: ["y5", "brasil"],
    books: [
      ["1964: História do regime militar brasileiro", "Marcos Napolitano"],
      ["Ditadura e democracia no Brasil", "Daniel Aarão Reis"],
    ],
  },
  {
    num: 43,
    topic: "Neoliberalismo e globalização financeira",
    shelves: ["y5"],
    books: [
      ["Globalists", "Quinn Slobodian"],
      ["Crashed", "Adam Tooze"],
    ],
  },
  {
    num: 44,
    topic: "Antropoceno e história planetária",
    shelves: ["y5"],
    books: [
      ["Something New Under the Sun", "J. R. McNeill"],
      ["The Climate of History in a Planetary Age", "Dipesh Chakrabarty"],
    ],
  },
  { num: 45, topic: "Síntese do século XX", shelves: ["y5"], books: [["Era dos Extremos", "Eric Hobsbawm"]] },
  {
    num: 46,
    topic: "Mundo pós-1991 e século XXI",
    shelves: ["y5"],
    books: [
      ["Age of Anger", "Pankaj Mishra"],
      ["Shutdown", "Adam Tooze"],
    ],
  },
  {
    num: 47,
    topic: "Interpretações do Brasil",
    shelves: ["brasil"],
    books: [
      ["Casa-grande & senzala", "Gilberto Freyre"],
      ["Raízes do Brasil", "Sérgio Buarque de Holanda"],
      ["Formação do Brasil contemporâneo", "Caio Prado Jr."],
      ["Formação econômica do Brasil", "Celso Furtado"],
      ["O povo brasileiro", "Darcy Ribeiro"],
    ],
  },
  {
    num: 48,
    topic: "Capstone de longa duração",
    shelves: ["y5"],
    books: [["O Mediterrâneo e o mundo mediterrânico na época de Filipe II", "Fernand Braudel"]],
  },
];

// Template catalog

export const TEMPLATES: Template[] = [
  {
    id: "reading-historia",
    group: "reading",
    type: "reading_list",
    title: "História — leitura cronológica",
    color: "var(--cat-4)",
    blurb:
      "Estante completa em ordem cronológica: 48 módulos em 6 prateleiras, com busca, filtro e marca de lido/lendo.",
    config: {
      occurrence_granularity: "identity",
      layout: "shelf",
      shelves: HISTORIA_SHELVES,
      sections: HISTORIA_SECTIONS,
    },
    shelves: HISTORIA_SHELVES,
    sections: HISTORIA_SECTIONS,
    modules: HISTORIA_MODULES,
  },
  {
    // Born EMPTY (block D): the page has an empty state that teaches + "add" right there.
    id: "reading-simple",
    group: "reading",
    type: "reading_list",
    title: "Leituras",
    color: "var(--cat-4)",
    blurb: "Uma lista simples de livros, com três estados: lendo, lido e relendo.",
    config: { occurrence_granularity: "identity" },
  },
  {
    // Born EMPTY (block D): example items leaked into Today on day 0 (list = date granularity).
    id: "tasks-day",
    group: "tasks",
    type: "list",
    title: "Lista do dia",
    color: "var(--cat-3)",
    blurb: "Lista do dia: tudo reseta amanhã. Nada aqui é obrigatório.",
    config: { occurrence_granularity: "date" },
  },
  {
    // Shopping list: PERSISTENT (identity), several lists per user (NOT a singleton). Checking = "in the cart"; the
    // sum (Σ qtde × preco) closes in the footer. Born EMPTY (block D): the hardcoded "Arroz" (pt) is gone; the page
    // has an empty state that teaches + composes right there.
    id: "shopping-list",
    group: "shopping",
    type: "shopping",
    title: "Compras",
    color: "var(--cat-2)",
    blurb: "Itens com preço e quantidade; a soma fecha embaixo. Marque o que já pegou.",
    config: { occurrence_granularity: "identity" },
  },
  {
    id: "routine-week",
    group: "routine",
    type: "rhythm",
    title: "Ritmo semanal",
    color: "var(--cat-1)",
    blurb:
      "Cada dia pede suas coisas — por período (manhã, tarde, noite), sem horário. A semana é o plano; as âncoras não se movem.",
    config: {
      occurrence_granularity: "week",
      // Anchors: fixed-time commitments that do not move. (Editable as items with kind "anchor" on the source
      // page.)
      //
      // FR1 (2026-07-18): `moments.*.trigger` ("após acordar"/"após almoço"/"após jantar") NO LONGER lives here: it
      // was hardcoded pt text, seeded verbatim into en/es accounts (CONTRACTS §8). Same pact as the title (D17):
      // the worker resolves the trigger in the account language AT CREATION (POST /sources/from-template,
      // RHYTHM_TRIGGERS dictionary) and stores it as DATA, never re-translated afterwards. Without `moments` here,
      // the template is only the skeleton (granularity + morning/afternoon/evening periods, editable structure).
      // #13: NO prescribed reading system / rules / minimum mode, and NO seeded items. The routine
      // is born EMPTY like the other sources (block D): the page teaches (the "invitation" + "what lives here") and
      // you build your own. Those blocks were a stranger's reading philosophy and leaked into Today.
    },
  },
  {
    // Born EMPTY (block D): the routine of a specific apartment (balcony/meal prep/curtain, 19 tasks) was removed:
    // it leaked into Today and was "a stranger's home". The page has an empty state that teaches how to build the
    // cycle right there.
    id: "home-cycle",
    group: "home",
    type: "cycle",
    title: "Casa",
    color: "var(--cat-2)",
    blurb:
      "Rotina que cicla em 4 semanas: o de todo dia, o semanal e as faxinas quinzenais/mensais distribuídas pra não acumular.",
    config: { cycle_weeks: 4 },
  },
  // Studies: ONE generic `planner` engine (labels/dates/exams 100% editable). Born EMPTY (block D): another
  // person's fictional plan (Calculus/Physics + "Exam in 9 days") leaked into Today on day 0, the worst kind of
  // seed data. The page has an empty state that teaches how to create the 1st subject + task right there.
  {
    id: "study-plan",
    group: "study",
    type: "planner",
    title: "Estudos",
    color: "var(--cat-3)",
    blurb: "Disciplinas com cor e prazo + um plano por semana, com as provas em destaque. Tudo do seu jeito.",
    config: { disciplines: [] },
  },
  {
    id: "tasks-board",
    group: "tasks",
    type: "tasks",
    title: "A fazer",
    color: "var(--cat-3)",
    blurb: "Quadro de tarefas: seções, tom de urgência, arquivar e lixeira. O que não tem data mora aqui.",
    config: { sections: ["Hoje", "Esta semana"] },
    // Born EMPTY: Tasks is created with type+title only (TasksPage), never by this template: the 3 example items
    // ("Pagar uma conta"…) were dead code AND the anti-pattern of seeding real data.
  },
  // NOTE: the workout templates (workout-fullbody/ppl/upper-lower/bro/running) were REMOVED: the essentialist
  // gallery creates the Workout EMPTY and the split/modality is chosen on the page itself (WorkoutView →
  // WorkoutSetup → seed in shared/workout.ts). Ready presets were redundant.
  {
    // NOW pool (picks ONE activity when you get stuck). group "now" is NOT in the creation gallery
    // (TEMPLATE_GROUP_ORDER does not list it): the pool is managed inside the NOW tab; the gallery refers to it
    // through the "sorteio" entry (singleton).
    id: "picker-now",
    group: "now",
    type: "picker",
    title: "Quando travar",
    color: "var(--cat-1)",
    blurb: "Coisas que você gosta de fazer. Quando travar ou não souber o que fazer, sorteia UMA e vai — sem pensar.",
    config: {},
    // Born EMPTY (block D · decision 2026-07-07): NOW starts empty and the /now page itself invites saving the 1st
    // activity (with tappable suggestion chips). No seeded starter pool.
  },
];

// ESSENTIALIST GALLERY (decision 2026-07-02): creation offers FEW right areas; variation (workout split, term
// system) is a CHOICE at creation, never a separate entry. Labels/questions are chrome (i18n: areas.gallery.*).
// `createTitle` is default DATA (pt, like template titles). Singleton: disappears while a source of the type exists
// (Rhythm/Picker here; Tasks/Calendar have their own tab and are not even listed).

export interface GalleryChoice {
  id: string;
  template?: string; // internal preset
  createTitle?: string; // creates empty with this title (default data)
}

export interface GalleryEntry {
  id: string;
  type: SourceType;
  template?: string; // creates directly (no choice step)
  createTitle?: string; // creates empty with this title (default data), no template
  choices?: GalleryChoice[];
  singleton?: boolean;
}

export const GALLERY: GalleryEntry[] = [
  // Workout: SINGLE entry (essentialist gallery). "How do you train?" (modality → split) is INTERNAL CONFIGURATION,
  // guided on the workout page itself when it starts empty (WorkoutView → WorkoutSetup). The gallery only creates
  // the source and takes you there.
  { id: "treino", type: "workout", createTitle: "Treino" },
  // Studies: SINGLE entry. The 4 sub-choices by system/region (semestres/terms/bimestres/livre) only existed to
  // seed example subjects+exams, which are gone (block D). With no data to seed, the choices came out identical;
  // the planner starts empty and is configured on the page itself.
  { id: "estudos", type: "planner", template: "study-plan" },
  { id: "leituras", type: "reading_list", template: "reading-simple" },
  // ROUTINE (#15): the `cycle` engine is not just "Home": it is a cycling routine that you name/theme (Home,
  // Self-care, Beauty, Pets…). Same engine, a configuration flavor; never one entry per flavor.
  { id: "rotina", type: "cycle", template: "home-cycle" },
  // Shopping is NOT a singleton: you can have several lists (grocery, pharmacy, market…), and it is distinct
  // (price/Σ).
  { id: "compras", type: "shopping", template: "shopping-list" },
  // DAY LIST: back in the gallery (reverting #10): people missed sources that "do not show up" and looked for a
  // simple list in an area. Differs from the to-do board: this one RESETS tomorrow (date granularity), a
  // lightweight checklist.
  { id: "lista", type: "list", template: "tasks-day" },
  // NOTE: fixed text page that LIVES in an area (home Wi-Fi, measurements, a tested recipe). The `note` engine
  // always existed (renderer in SourcePage) but never had a creation entry. Long/organized writing stays in the
  // Notebook; this is the area's post-it.
  { id: "nota", type: "note" },
  // TIMETABLE: fixed weekly times (classes, shifts). Card on Today and layer on the Calendar.
  { id: "grade", type: "timetable" },
  { id: "sorteio", type: "picker", template: "picker-now", singleton: true },
  { id: "ritmo", type: "rhythm", template: "routine-week", singleton: true },
];

/** Single-role types: a second one is not created while one exists (gallery AND "from scratch"). */
export const SINGLETON_TYPES: SourceType[] = ["rhythm", "tasks", "picker"];

export function getTemplate(id: string): Template | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

/** What to instantiate from a template: the source and its items already expanded. */
export interface InstantiatedTemplate {
  type: SourceType;
  title: string;
  icon: string | null;
  color: string | null;
  config: Record<string, unknown>;
  items: Required<TemplateItem>[];
}

/** Expands a template into a source + items (books on a shelf become items with payload). */
export function instantiateTemplate(t: Template, titleOverride?: string): InstantiatedTemplate {
  const items: Required<TemplateItem>[] = [];

  if (t.modules) {
    // Reading shelf: each book is an item; module/section/shelf become payload.
    for (const m of t.modules) {
      for (const [title, author, optional] of m.books) {
        items.push({
          title,
          kind: "book",
          payload: {
            author,
            optional: !!optional,
            module: m.topic,
            moduleNum: m.num,
            shelves: m.shelves,
          },
        });
      }
    }
  }

  for (const it of t.items ?? []) {
    // Shallow copy of the payload: the planner branch below MUTATES payload.date/dayOffset, and the template is a
    // module const (persists in the worker isolate). Without the clone, the 2nd instance would lose the already
    // deleted dayOffset → items without a date, which would not land on Today.
    items.push({ title: it.title, kind: it.kind ?? "", payload: { ...(it.payload ?? {}) } });
  }

  // Planner: items with `dayOffset` become a DATE relative to today (an example is never born in the past).
  if (t.type === "planner") {
    const base = new Date();
    for (const it of items) {
      const off = it.payload.dayOffset;
      if (typeof off === "number") {
        const d = new Date(base);
        d.setDate(d.getDate() + off);
        it.payload.date = isoDate(d);
        delete it.payload.dayOffset;
      }
    }
  }

  return {
    type: t.type,
    title: titleOverride?.trim() || t.title,
    icon: t.icon ?? null, // zero-emoji: templates no longer store an icon (UI resolves by type)
    color: t.color ?? null,
    config: t.config ?? {},
    items,
  };
}

// THE DEFAULT CATEGORIES WERE REMOVED FROM HERE (product decision, 2026-09-02): registration seeded
// Work/Studies/Health/Home/Personal, a taxonomy of ours that the person had to take apart before building their
// own. A new account starts with no folder and the Library shows the way to the first one. DEFAULT_AREAS,
// defaultAreaName and the DefaultArea interface were removed as orphans; old accounts were NOT touched (those
// folders became user data). The INITIAL NOW POOL was removed from here (product decision, 2026-07-07): NOW starts
// EMPTY and the person fills in their own activities. Before, registration seeded a STARTER_POOL per locale so that
// "the ✦ door never opens empty"; now the NOW page (/now) EXPLAINS what it is and invites adding the first
// activity, and creates the singleton picker (empty) on the 1st visit. The starterPool() function and the
// STARTER_POOL constant were removed as orphans.
