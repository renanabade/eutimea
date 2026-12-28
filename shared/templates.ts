// shared/templates.ts — TEMPLATES como FONTE DE VERDADE (compartilhada worker+client).
//
// Um template descreve o ESQUELETO de uma fonte: tipo e config. Serve à galeria "criar fonte a
// partir de template" (ARCHITECTURE §4–5). O onboarding cria o ritmo do
// próprio usuário.
//
// POLÍTICA DE DADO SEMENTE (auditoria Bloco D · T3, CRITERIOS §6, 2026-07-08):
// as fontes da galeria nascem VAZIAS — nada de "rotina de um estranho" ancorada em datas do
// usuário (Cálculo/Física + prova, varanda/marmita, Arroz, livros em pt). Cada tela tem
// empty-state que ENSINA o caminho e cria ali mesmo (D15), sem dado semeado na conta. Exemplo
// ancorado em data NUNCA vaza pro Hoje
// do dia 0. O `title` default abaixo é só FALLBACK (pt): o client resolve o título no idioma do
// usuário no momento da criação e o congela (D17, CONTRACTS §8) — nunca re-traduzido depois.
//
// Todo texto de DADO aqui é verbatim (pt) — nunca passa por i18n (CONTRACTS §8). Só a galeria
// (rótulos de UI) é traduzida no client.

import type { SourceType } from "./types";
import { isoDate } from "./occurrence";

/** Um livro dentro de um módulo de leitura: [título, autor, opcional?]. */
export type TemplateBook = [string, string, boolean?];

/** Um módulo da estante (estilo Lore): tópico + tags de prateleira + livros. */
export interface ReadingModule {
  num: number;
  topic: string;
  shelves: string[]; // ids em config.shelves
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
  title: string; // título-padrão da fonte (dado do usuário)
  // ícone: NULL por política zero-emoji (auditoria T2). A UI resolve o ícone por `type`
  // via <SourceIcon/> — nenhum emoji vai pro banco. Mantido opcional só pra compat.
  icon?: string | null;
  color?: string;
  /** texto curto explicativo, exibido no card da galeria (dado, pt). */
  blurb: string;
  config?: Record<string, unknown>;
  items?: TemplateItem[];
  // --- especiais da estante de leitura (layout "shelf") ---
  shelves?: { id: string; label: string }[];
  /** cabeçalho de seção que precede o módulo de número-chave. */
  sections?: Record<string, string>;
  modules?: ReadingModule[];
}

export type TemplateGroup = "study" | "reading" | "routine" | "tasks" | "home" | "now" | "fitness" | "shopping";

// ─────────────────────────────────────────────────────────────────────────────
// História — leitura cronológica (a "Lore" do firelink): 48 módulos, 6 prateleiras.
// ─────────────────────────────────────────────────────────────────────────────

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

// ─────────────────────────────────────────────────────────────────────────────
// Catálogo de templates
// ─────────────────────────────────────────────────────────────────────────────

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
    // Nasce VAZIA (Bloco D): a página tem empty-state que ensina + "adicionar" ali mesmo.
    id: "reading-simple",
    group: "reading",
    type: "reading_list",
    title: "Leituras",
    color: "var(--cat-4)",
    blurb: "Uma lista simples de livros, com três estados: lendo, lido e relendo.",
    config: { occurrence_granularity: "identity" },
  },
  {
    // Nasce VAZIA (Bloco D): itens de exemplo vazavam pro Hoje do dia 0 (list = granularidade date).
    id: "tasks-day",
    group: "tasks",
    type: "list",
    title: "Lista do dia",
    color: "var(--cat-3)",
    blurb: "Lista do dia: tudo reseta amanhã. Nada aqui é obrigatório.",
    config: { occurrence_granularity: "date" },
  },
  {
    // Lista de compras: PERSISTENTE (identity), várias listas por usuário (NÃO singleton).
    // Marcar = "no carrinho"; a soma (Σ qtde × preço) fecha no rodapé. Nasce VAZIA (Bloco D):
    // o "Arroz" hardcoded (pt) saiu; a página tem empty-state que ensina + compor ali mesmo.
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
      // Âncoras: compromissos fixos de horário, que não se movem.
      // (Editáveis como itens com kind "anchor" na página da fonte.)
      //
      // FR1 (auditoria CHECKLIST_ANALISE, 2026-07-18): `moments.*.trigger` ("após acordar"/"após
      // almoço"/"após jantar") NÃO mora mais aqui — era texto pt cravado, semeado verbatim pra
      // contas en/es (CONTRACTS §8). Mesmo pacto do título (D17): o worker resolve o trigger pelo
      // idioma da conta NA CRIAÇÃO (POST /sources/from-template, dicionário RHYTHM_TRIGGERS) e
      // grava como DADO — nunca re-traduzido depois. Sem `moments` aqui, o template fica só o
      // esqueleto (granularidade + períodos manhã/tarde/noite, estrutura editável).
      //
      // #13: SEM sistema-de-leituras / regras / modo-mínimo prescritos, e SEM itens semeados. A rotina
      // nasce VAZIA como as outras fontes (Bloco D) — a página ensina (o "convite" + "o que vive aqui")
      // e você monta o seu. Aqueles blocos eram a filosofia de leitura de um estranho e vazavam pro Hoje.
    },
  },
  {
    // Nasce VAZIA (Bloco D): a rotina de um apê específico (varanda/marmita/cortina, 19 tarefas)
    // saiu — vazava pro Hoje e era "a casa de um estranho". A página tem empty-state que ensina
    // a montar o ciclo ali mesmo.
    id: "home-cycle",
    group: "home",
    type: "cycle",
    title: "Casa",
    color: "var(--cat-2)",
    blurb:
      "Rotina que cicla em 4 semanas: o de todo dia, o semanal e as faxinas quinzenais/mensais distribuídas pra não acumular.",
    config: { cycle_weeks: 4 },
  },
  // Estudos: UM motor `planner` genérico (rótulos/datas/provas 100% editáveis). Nasce VAZIO
  // (Bloco D): o plano fictício de outra pessoa (Cálculo/Física + "Prova em 9 dias") vazava pro
  // Hoje do dia 0 — o pior tipo de dado semente. A página tem empty-state que ensina a criar a
  // 1ª disciplina + tarefa ali mesmo.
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
    // Nasce VAZIO: a Tarefas é criada só com tipo+título (TasksPage), nunca por este template — os
    // 3 itens de exemplo ("Pagar uma conta"…) eram código morto E o anti-padrão de semear dado real.
  },
  // OBS: os templates de treino (workout-fullbody/ppl/upper-lower/bro/running) SAÍRAM — a galeria
  // essencialista cria o Treino VAZIO e a divisão/modalidade é escolhida na própria página
  // (WorkoutView → WorkoutSetup → seed em shared/workout.ts). Presets prontos eram redundantes.
  {
    // Pool do NOW (sorteia UMA atividade quando travar). group "now" NÃO entra na galeria de criação
    // (TEMPLATE_GROUP_ORDER não o lista) — o pool é gerenciado dentro da aba do NOW; a galeria o
    // referencia pela entrada "sorteio" (singleton).
    id: "picker-now",
    group: "now",
    type: "picker",
    title: "Quando travar",
    color: "var(--cat-1)",
    blurb: "Coisas que você gosta de fazer. Quando travar ou não souber o que fazer, sorteia UMA e vai — sem pensar.",
    config: {},
    // Nasce VAZIO (Bloco D · decisão 2026-07-07): o Agora começa vazio e a própria página /now
    // convida a guardar a 1ª atividade (com chips de sugestão tocáveis). Sem starter pool semeado.
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// GALERIA ESSENCIALISTA (decisão 2026-07-02): a criação oferece POUCAS áreas certas;
// variação (divisão de treino, sistema de períodos) é ESCOLHA na criação — nunca uma
// entrada separada. Rótulos/perguntas são chrome (i18n: areas.gallery.*). `createTitle`
// é DADO default (pt, como os títulos dos templates). Singleton: some enquanto existir
// uma fonte do tipo (Ritmo/Sorteio aqui; Tarefas/Agenda têm aba própria e nem entram).
// ─────────────────────────────────────────────────────────────────────────────

export interface GalleryChoice {
  id: string;
  template?: string; // preset interno
  createTitle?: string; // cria vazio com este título (dado default)
}

export interface GalleryEntry {
  id: string;
  type: SourceType;
  template?: string; // cria direto (sem passo de escolha)
  createTitle?: string; // cria vazio com este título (dado default) — sem template
  choices?: GalleryChoice[];
  singleton?: boolean;
}

export const GALLERY: GalleryEntry[] = [
  // Treino: entrada ÚNICA (galeria essencialista). O "como você treina?" (modalidade →
  // divisão) é CONFIGURAÇÃO INTERNA, guiada na própria página do treino quando ele nasce
  // vazio (WorkoutView → WorkoutSetup). A galeria só cria a fonte e leva pra lá.
  { id: "treino", type: "workout", createTitle: "Treino" },
  // Estudos: entrada ÚNICA. As 4 sub-escolhas por sistema/região (semestres/terms/bimestres/livre)
  // só existiam pra semear disciplinas+provas de exemplo — que saíram (Bloco D). Sem dado a semear,
  // as escolhas nasciam idênticas; o planner nasce vazio e é configurado na própria página.
  { id: "estudos", type: "planner", template: "study-plan" },
  { id: "leituras", type: "reading_list", template: "reading-simple" },
  // ROTINA (#15): o motor `cycle` não é só "Casa" — é uma rotina que cicla, que você nomeia/tematiza
  // (Casa, Auto-cuidado, Beleza, Pets…). Mesmo motor, sabor de configuração; nunca uma entrada por sabor.
  { id: "rotina", type: "cycle", template: "home-cycle" },
  // Compras NÃO é singleton: pode-se ter várias listas (mercado, farmácia, feira…) — e é distinta (preço/Σ).
  { id: "compras", type: "shopping", template: "shopping-list" },
  // LISTA DO DIA — de volta à galeria (revertendo o #10): o teste geral do autor sentiu falta de
  // fontes que "não aparecem", e o Mike da simulação-20 procurou uma lista simples numa área e quase
  // desistiu. Difere do quadro A fazer: esta RESETA amanhã (granularidade date) — checklist leve.
  { id: "lista", type: "list", template: "tasks-day" },
  // NOTA — página fixa de texto que MORA numa área (o Wi-Fi da casa, medidas, a receita testada).
  // O motor `note` sempre existiu (renderer no SourcePage), mas nunca teve porta de criação.
  // Escrita longa/organizada segue no Caderno; isto é o post-it da área.
  { id: "nota", type: "note" },
  // GRADE: horários fixos da semana (aulas, turnos). Cartão no Hoje e camada no Calendário.
  { id: "grade", type: "timetable" },
  { id: "sorteio", type: "picker", template: "picker-now", singleton: true },
  { id: "ritmo", type: "rhythm", template: "routine-week", singleton: true },
];

/** Tipos de papel único: não se cria um segundo enquanto existir (galeria E "do zero"). */
export const SINGLETON_TYPES: SourceType[] = ["rhythm", "tasks", "picker"];

export function getTemplate(id: string): Template | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

/** O que instanciar a partir de um template: a fonte e seus itens já expandidos. */
export interface InstantiatedTemplate {
  type: SourceType;
  title: string;
  icon: string | null;
  color: string | null;
  config: Record<string, unknown>;
  items: Required<TemplateItem>[];
}

/** Expande um template numa fonte + itens (livros de uma estante viram itens com payload). */
export function instantiateTemplate(t: Template, titleOverride?: string): InstantiatedTemplate {
  const items: Required<TemplateItem>[] = [];

  if (t.modules) {
    // Estante de leitura: cada livro é um item; o módulo/seção/prateleira viram payload.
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
    // Cópia rasa do payload: o ramo do planner abaixo MUTA payload.date/dayOffset, e o template é
    // um const de módulo (persiste no isolate do worker). Sem o clone, a 2ª instância perderia o
    // dayOffset já deletado → itens sem data, que não cairiam no Today.
    items.push({ title: it.title, kind: it.kind ?? "", payload: { ...(it.payload ?? {}) } });
  }

  // Planner: itens com `dayOffset` viram uma DATA relativa a hoje (exemplo nunca nasce no passado).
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
    icon: t.icon ?? null, // zero-emoji: templates não gravam mais ícone (UI resolve por type)
    color: t.color ?? null,
    config: t.config ?? {},
    items,
  };
}

// AS CATEGORIAS PADRÃO SAÍRAM DAQUI (decisão do autor, 2026-09-02): o registro semeava
// Trabalho/Estudos/Saúde/Casa/Pessoal, uma taxonomia nossa que a pessoa tinha que desmontar antes
// de montar a dela. Conta nova nasce sem pasta nenhuma e a Biblioteca mostra o caminho da primeira.
// DEFAULT_AREAS, defaultAreaName e a interface DefaultArea foram removidas por ficarem órfãs —
// contas antigas NÃO foram tocadas (aquelas pastas viraram dado do usuário).
// O POOL INICIAL DO AGORA saiu daqui (decisão do autor, 2026-07-07): o Agora começa VAZIO —
// a pessoa preenche as próprias atividades. Antes o registro semeava um STARTER_POOL por
// locale pra "a porta ✦ nunca abrir vazia"; agora a página do Agora (/now) EXPLICA o que é e
// convida a adicionar a primeira atividade, e cria o picker singleton (vazio) na 1ª visita.
// A função starterPool() e a constante STARTER_POOL foram removidas por ficarem órfãs.
