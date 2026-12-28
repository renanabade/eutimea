// worker/lib/sourceCrypto.ts — cifra de Classe C em sources/source_items/categories/scenarios
// (docs/ENCRYPTION.md v2, fatia 4). Mesmo regime 'server' de worker/lib/contentCrypto.ts
// (agenda_events.title já segue este padrão) — só que aqui tem DUAS formas:
//
//  1. Campo simples (sources.title, categories.name, scenarios.name): uma coluna de texto vira
//     `<coluna>_enc` + flag `enc`, exatamente como agenda_events.title.
//  2. source_items.payload_json: o Worker PRECISA ler/escrever `dayOffset` em claro (clone de
//     rotina, worker/routes/scenarios.ts materializa `dayOffset` → `date`) e
//     validar `preco`/`qtde` em claro (lista de compras, worker/routes/sources.ts). O texto que a
//     PESSOA digitou dentro do payload — nota da tarefa, foco do treino, autor/módulo da leitura,
//     o corpo da página "Escrever" embutida numa fonte — sai pra um blob à parte (`payload_enc`),
//     cifrado junto com o título (mesma DEK, mesma linha).
//
// `section` (Tarefas) fica de FORA da lista de chaves cifradas — SEMPRE foi estrutural (uma
// REFERÊNCIA), nunca texto: até 0025 o valor gravado ali era o próprio NOME da seção (mistura de
// identificador com rótulo humano); a partir de 0025 (migrations/0025_tasks_section_id.sql) vira
// um ID opaco, igual `shelves`/`discipline` (que já eram só referências). Ver a seção "TAREFAS:
// seções por ID" no fim deste arquivo pro modelo {id, label} e a cifra do rótulo.

import type { Env } from "../env";
import { getOrCreateDek, encryptField, decryptField } from "./contentCrypto";

// ── payload_json de source_items: separa TEXTO (cifra) de ESTRUTURA (fica em claro) ──────────
// Lista fechada e pequena de propósito: qualquer chave NOVA que alguém acrescentar amanhã cai do
// lado "estrutura" por padrão (não é adicionada aqui) — o comportamento seguro por omissão é NÃO
// cifrar por engano algo que o Worker precise ler, nunca o contrário. Se uma chave de texto nova
// aparecer (ex.: um campo livre num tipo de fonte futuro), ela entra nesta lista explicitamente.
export const ITEM_TEXT_KEYS = ["note", "focus", "author", "module", "body", "reading_tags"] as const;

/** Tira do payload as chaves de TEXTO (Classe C) — o que sobra é estrutura que o Worker/cliente
 *  usa pra filtrar, ordenar ou calcular (state, tone, date, dow, moment, time, exam, optional,
 *  moduleNum, cycle, freq, preco, qtde, dayOffset, shelves, discipline, rev, section — os dois
 *  últimos são REFERÊNCIAS a algo nomeado em config_json, não o nome em si). String vazia não
 *  vira ciphertext à toa (nada a proteger) — fica no lado claro. */
export function splitItemPayload(payload: Record<string, unknown>): {
  clear: Record<string, unknown>;
  text: Record<string, unknown>;
} {
  const clear: Record<string, unknown> = { ...payload };
  const text: Record<string, unknown> = {};
  for (const k of ITEM_TEXT_KEYS) {
    const v = clear[k];
    if ((typeof v === "string" && v !== "") || (k === "reading_tags" && Array.isArray(v))) {
      text[k] = v;
      delete clear[k];
    }
  }
  return { clear, text };
}

/** Reconstrói o payload pro cliente: estrutura (sempre em claro) + texto (decifrado, se havia). */
export function mergeItemPayload(
  clear: Record<string, unknown>,
  text: Record<string, unknown>,
): Record<string, unknown> {
  return { ...clear, ...text };
}

interface EncTitleRow {
  id: string;
  user_id: string;
  title: string;
  title_enc: string | null;
  enc: number;
}

/** Decifra um campo `title` simples (sources.title, e por composição categories.name/
 *  scenarios.name via decryptName abaixo) — a DEK é do DONO da linha (`row.user_id`), nunca de
 *  quem pede: essencial pro compartilhamento de fontes (CONTRACTS §9). `table` é o nome REAL da
 *  tabela onde a linha mora (AAD v2, docs/ENCRYPTION.md item C) — tem que bater com o `table`
 *  usado em `encryptTitle` na hora de cifrar, senão o GCM rejeita. */
export async function decryptTitle(db: D1Database, env: Env, table: string, row: EncTitleRow): Promise<string> {
  if (row.enc !== 1 || !row.title_enc) return row.title;
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return row.title; // CONTENT_KEK removido depois de cifrar — não derruba a request
  return decryptField(row.title_enc, dek, table, row.id, "title");
}

/** Cifra um `title` simples pra gravar. Sem DEK (cifra desligada), devolve o claro de sempre. */
export async function encryptTitle(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  id: string,
  title: string,
): Promise<{ title: string; titleEnc: string | null; enc: number }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { title, titleEnc: null, enc: 0 };
  return { title: "", titleEnc: await encryptField(title, dek, table, id, "title"), enc: 1 };
}

// `categories.name` e `scenarios.name` são o MESMO formato de sources.title (uma coluna de
// texto + `name_enc` + `enc`) — reexporta com o nome do campo pra não confundir na leitura das
// rotas (categories.ts e scenarios.ts continuam com `name`, sources.ts com `title`).
export const decryptName = decryptTitle;
export const encryptName = encryptTitle;

interface EncItemRow {
  id: string;
  user_id: string;
  title: string;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}

/** Decifra título + o texto do payload de um item. `clearPayload` é o `payload_json` já
 *  parseado por quem chama (evita reparsear) — a estrutura dele nunca muda; só as chaves de
 *  `ITEM_TEXT_KEYS` (se cifradas) são mescladas de volta. */
export async function decryptItemFields(
  db: D1Database,
  env: Env,
  row: EncItemRow,
  clearPayload: Record<string, unknown>,
): Promise<{ title: string; payload: Record<string, unknown> }> {
  if (row.enc !== 1) return { title: row.title, payload: clearPayload };
  const dek = await getOrCreateDek(db, env, row.user_id);
  return decryptItemFieldsWithDek(row, clearPayload, dek);
}

/** Variante para operações em lote que já resolveram a DEK uma única vez. */
export async function decryptItemFieldsWithDek(
  row: EncItemRow,
  clearPayload: Record<string, unknown>,
  dek: CryptoKey | null,
): Promise<{ title: string; payload: Record<string, unknown> }> {
  if (row.enc !== 1) return { title: row.title, payload: clearPayload };
  if (!dek) return { title: row.title, payload: clearPayload }; // CONTENT_KEK removido — não derruba

  // table fixa: esta função SÓ cifra source_items (AAD v2, docs/ENCRYPTION.md item C).
  const title = row.title_enc ? await decryptField(row.title_enc, dek, "source_items", row.id, "title") : row.title;
  let payload = clearPayload;
  if (row.payload_enc) {
    const text = JSON.parse(await decryptField(row.payload_enc, dek, "source_items", row.id, "payload")) as Record<
      string,
      unknown
    >;
    payload = mergeItemPayload(clearPayload, text);
  }
  return { title, payload };
}

/** Cifra título + payload pra gravar. `userId` é sempre o DONO da fonte (ownerId resolvido por
 *  sourceAccess — nunca quem está pedindo, num galho compartilhado). Sem DEK, devolve tudo em
 *  claro (comportamento de sempre). */
export async function encryptItemFields(
  db: D1Database,
  env: Env,
  userId: string,
  id: string,
  title: string,
  payload: Record<string, unknown>,
): Promise<{
  title: string;
  titleEnc: string | null;
  payloadJson: string;
  payloadEnc: string | null;
  enc: number;
}> {
  const dek = await getOrCreateDek(db, env, userId);
  return encryptItemFieldsWithDek(dek, id, title, payload);
}

/** Variante para operações em lote que já resolveram a DEK uma única vez. */
export async function encryptItemFieldsWithDek(
  dek: CryptoKey | null,
  id: string,
  title: string,
  payload: Record<string, unknown>,
): Promise<{
  title: string;
  titleEnc: string | null;
  payloadJson: string;
  payloadEnc: string | null;
  enc: number;
}> {
  if (!dek) {
    return { title, titleEnc: null, payloadJson: JSON.stringify(payload), payloadEnc: null, enc: 0 };
  }
  const { clear, text } = splitItemPayload(payload);
  const payloadEnc =
    Object.keys(text).length > 0 ? await encryptField(JSON.stringify(text), dek, "source_items", id, "payload") : null;
  return {
    title: "",
    titleEnc: await encryptField(title, dek, "source_items", id, "title"),
    payloadJson: JSON.stringify(clear),
    payloadEnc,
    enc: 1,
  };
}

// ── TAREFAS: seções por ID (migrations/0025_tasks_section_id.sql) ──────────────────────────
//
// config.sections vira uma lista de {id, label} — o MESMO modelo que shelves/disciplines (Livros/
// Estudos) já usam. `id` é estrutural: fica em claro em `config_json.sections` (array de ids) e é
// o valor gravado em `payload_json.section` de cada item — uma REFERÊNCIA, não texto, exatamente
// como `shelves`/`discipline` já eram. `label` é o que a pessoa digitou: Classe C, cifrado à
// parte (nunca dentro de `config_json`), no mesmo padrão título/título_enc — só que aqui é um
// MAPA {id: label} inteiro (uma fonte pode ter várias seções), não um campo único.
//
// Duas fontes de verdade por linha:
//   • `sections_conv` (0/1): esta fonte JÁ foi convertida pro modelo por id? 0 = formato LEGADO —
//     `config.sections` são os PRÓPRIOS rótulos (string[]), `section_links` é chaveado por rótulo,
//     `payload.section` guarda o rótulo direto. O leitor sintetiza {id: rótulo, label: rótulo}
//     nesse caso (id === rótulo) — o CLIENTE nunca soube a diferença, sempre viu {id,label}.
//   • `sections_enc` (0/1): SÓ importa quando sections_conv=1 — 1 = o mapa de rótulos está em
//     `sections_label_enc` (cifrado); 0 = está em `sections_label_json` (claro, cifra desligada).
//     É um flag PRÓPRIO — nunca reaproveita o `enc` do título (ver comentário na migration: são
//     dois relógios diferentes, cada um avança quando o campo DELE é tocado).
//
// A conversão nome→id acontece sob demanda: primeiro PATCH que envia `config.sections` (o cliente
// atualizado sempre manda {id,label}[], então a partir do 1º toque a fonte já é sections_conv=1)
// OU pelo backfill (worker/lib/backfill.ts), que converte fontes nunca tocadas — SEMPRE junto com
// a reescrita de `payload.section` de TODOS os itens da mesma fonte, na MESMA transação
// (`db.batch`), pra nunca deixar item órfão numa seção que só a metade converteu.

export const SECTION_ID_PREFIX = "sec_";

/** ID opaco de seção — curto o bastante pra não inchar `config_json`, longo o bastante (12 hex =
 *  48 bits) pra colisão ser desprezível dentro de uma única fonte. */
export function newSectionId(): string {
  return `${SECTION_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export interface SectionLabelsRow {
  id: string;
  user_id: string;
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
}

/** Decifra o mapa {id: label} das seções de Tarefas — `{}` se a fonte ainda está no formato
 *  legado (sections_conv=0: não há mapa, os rótulos moram DIRETO em `config.sections`) ou se por
 *  algum motivo o mapa não existe/não decifra (nunca derruba a request — mesmo pacto de
 *  decryptTitle: uma seção sem rótulo resolvido cai pro id cru no lugar de quebrar a página). */
export async function decryptSectionLabels(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow,
): Promise<Record<string, string>> {
  if (row.sections_conv !== 1) return {};
  if (row.sections_enc !== 1) {
    if (!row.sections_label_json) return {};
    try {
      return JSON.parse(row.sections_label_json) as Record<string, string>;
    } catch {
      return {};
    }
  }
  if (!row.sections_label_enc) return {};
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return {}; // CONTENT_KEK removido depois de cifrar — não derruba a request
  try {
    const json = await decryptField(row.sections_label_enc, dek, table, row.id, "sections");
    return JSON.parse(json) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Cifra o mapa {id: label} pra gravar. Sem DEK, devolve em claro (comportamento de sempre quando
 *  a cifra está desligada — mesmo pacto de encryptTitle). */
export async function encryptSectionLabels(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  id: string,
  labels: Record<string, string>,
): Promise<{ json: string | null; enc: string | null; encFlag: number }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { json: JSON.stringify(labels), enc: null, encFlag: 0 };
  return { json: null, enc: await encryptField(JSON.stringify(labels), dek, table, id, "sections"), encFlag: 1 };
}

/** Traduz o config de uma fonte pro formato que o CLIENTE sempre viu: `sections` como lista de
 *  {id,label}. No-op (devolve `config` como está) se não há `sections` — cobre toda fonte que não
 *  é `tasks`, sem precisar checar o tipo aqui. `section_links` (vínculo por Área, N17) e
 *  `section_source_links` (vínculo por Fonte, 0020) NUNCA precisam tradução na leitura: já são (e
 *  sempre foram) referências <seção>→<algum outro id> — no legado a chave é o próprio rótulo
 *  (mesma string usada em `sections`), então passam retos pelo spread. */
export async function decorateSectionsForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(config.sections)) return config;
  if (row.sections_conv !== 1) {
    // legado: sections[] JÁ são os rótulos — sintetiza {id,label} com id === rótulo (o cliente
    // nunca viu essa diferença; é assim que "renomear" e "vincular por Área" sempre funcionaram).
    const names = (config.sections as unknown[]).filter((s): s is string => typeof s === "string");
    return { ...config, sections: names.map((name) => ({ id: name, label: name })) };
  }
  const labels = await decryptSectionLabels(db, env, table, row);
  const ids = (config.sections as unknown[]).filter((s): s is string => typeof s === "string");
  return { ...config, sections: ids.map((id) => ({ id, label: labels[id] ?? id })) };
}

export interface SectionsWriteResult {
  config: Record<string, unknown>;
  sectionsConv: number;
  sectionsEnc: number;
  sectionsLabelJson: string | null;
  sectionsLabelEnc: string | null;
}

/** Recebe o config do jeito que o CLIENTE manda (sections como [{id,label}]) e devolve o que
 *  gravar: `sections` vira ids puros em claro (estrutura), o mapa id→label sai pra cifra à parte.
 *  `null` se `config.sections` não é um array — quem chama mantém o config como veio, sem tocar
 *  em nada de seção (fonte que não é `tasks`, ou PATCH que não mexeu em sections).
 *
 *  Aceita também uma string solta dentro do array (o template morto "tasks-board" ainda semeia
 *  `sections: string[]`, shared/templates.ts, e uma chamada direta à API sem passar pelo cliente
 *  também cai aqui — tests/sourceLinks.test.ts exercita isso de propósito): ganha um id novo na
 *  hora, igual criar uma seção agora. Reusar sempre o `id` que veio do cliente pras entradas já
 *  existentes é o que torna "renomear" seguro: o id não muda, só o `label` no mapa — os itens
 *  continuam apontando pro MESMO id, então nunca ficam órfãos.
 *
 *  `section_links` (vínculo por Área) e `section_source_links` (vínculo por Fonte, 0020) são
 *  mapas IRMÃOS chaveados pela MESMA seção — remapeia as duas chaves pro id novo junto (senão uma
 *  entrada legada vira `sections: [id-novo]` com o vínculo ainda apontando pro NOME antigo, e a
 *  busca por seção no vínculo nunca mais bate). Reusar o `id` como chave (entrada já no formato
 *  novo) é uma identidade — idempotente. Chave que não corresponde a NENHUMA seção deste array é
 *  MANTIDA como está (nunca apaga um vínculo por conta própria — cascade calmo, mesmo pacto do
 *  resto do produto). */
export async function encryptSectionsForWrite(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  rowId: string,
  config: Record<string, unknown>,
): Promise<SectionsWriteResult | null> {
  if (!Array.isArray(config.sections)) return null;
  const ids: string[] = [];
  const labels: Record<string, string> = {};
  const oldKeyToNewId = new Map<string, string>();
  for (const entry of config.sections as unknown[]) {
    if (typeof entry === "string") {
      const id = newSectionId();
      ids.push(id);
      labels[id] = entry;
      oldKeyToNewId.set(entry, id); // legado: a CHAVE que os mapas irmãos usavam era o próprio rótulo
    } else if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
      const id = (entry as { id: string }).id;
      const label = typeof (entry as { label?: unknown }).label === "string" ? (entry as { label: string }).label : "";
      ids.push(id);
      labels[id] = label;
      oldKeyToNewId.set(id, id); // formato novo: identidade (o cliente já manda o id certo)
    }
    // entrada com formato desconhecido: ignorada (nunca quebra a request por um item estranho).
  }
  const nextConfig: Record<string, unknown> = { ...config, sections: ids };
  for (const linkKey of ["section_links", "section_source_links"] as const) {
    const raw = config[linkKey];
    if (!raw || typeof raw !== "object") continue;
    const remapped: Record<string, unknown> = {};
    for (const [oldKey, value] of Object.entries(raw as Record<string, unknown>)) {
      remapped[oldKeyToNewId.get(oldKey) ?? oldKey] = value;
    }
    nextConfig[linkKey] = remapped;
  }
  const enc = await encryptSectionLabels(db, env, table, userId, rowId, labels);
  return {
    config: nextConfig,
    sectionsConv: 1,
    sectionsEnc: enc.encFlag,
    sectionsLabelJson: enc.json,
    sectionsLabelEnc: enc.enc,
  };
}

// ── CONFIG ESTRUTURADO: texto separado da estrutura (migration 0041) ─────────────────

export interface PlannerTextRow {
  id: string;
  user_id: string;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
}

interface PlannerText {
  disciplines?: Record<string, { label?: string; deadline?: string }>;
  classes?: Record<string, { room?: string; building?: string; teacher?: string }>;
  timetable?: Record<string, { label?: string; detail?: string }>;
  periods?: Record<string, { label?: string }>;
  study_unit_custom?: string;
  study_period_custom?: string;
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : null;

const ownValue = (record: unknown, key: string): unknown => {
  const value = objectValue(record);
  return value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
};

/** Remove de configs estruturados somente strings de expressão pessoal. IDs, cores, datas, dias e
 * horas permanecem em config_json porque são estrutura usada pelos motores. Inclui Estudos e a
 * grade canônica de Rotina/timetable; os nomes de coluna `planner_*` permanecem por compatibilidade
 * com a migration 0041. */
export function splitPlannerConfig(config: Record<string, unknown>): {
  clear: Record<string, unknown>;
  text: PlannerText;
} {
  const clear: Record<string, unknown> = { ...config };
  const text: PlannerText = {};

  if (Array.isArray(config.disciplines)) {
    const labels = Object.create(null) as NonNullable<PlannerText["disciplines"]>;
    clear.disciplines = config.disciplines.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const key = typeof entry.key === "string" ? entry.key : "";
      const personal: { label?: string; deadline?: string } = {};
      if (typeof entry.label === "string") personal.label = entry.label;
      if (typeof entry.deadline === "string") personal.deadline = entry.deadline;
      delete next.label;
      delete next.deadline;
      if (key && Object.keys(personal).length > 0) labels[key] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.disciplines = labels;
  }

  if (Array.isArray(config.classes)) {
    const labels = Object.create(null) as NonNullable<PlannerText["classes"]>;
    clear.classes = config.classes.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal: { room?: string; building?: string; teacher?: string } = {};
      for (const key of ["room", "building", "teacher"] as const) {
        if (typeof entry[key] === "string") personal[key] = entry[key] as string;
        delete next[key];
      }
      if (id && Object.keys(personal).length > 0) labels[id] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.classes = labels;
  }

  if (Array.isArray(config.periods)) {
    const labels = Object.create(null) as NonNullable<PlannerText["periods"]>;
    clear.periods = config.periods.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      if (id && typeof entry.label === "string") labels[id] = { label: entry.label };
      delete next.label;
      return next;
    });
    if (Object.keys(labels).length > 0) text.periods = labels;
  }

  if (Array.isArray(config.timetable)) {
    const labels = Object.create(null) as NonNullable<PlannerText["timetable"]>;
    clear.timetable = config.timetable.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal: { label?: string; detail?: string } = {};
      for (const key of ["label", "detail"] as const) {
        if (typeof entry[key] === "string") personal[key] = entry[key] as string;
        delete next[key];
      }
      if (id && Object.keys(personal).length > 0) labels[id] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.timetable = labels;
  }

  for (const key of ["study_unit_custom", "study_period_custom"] as const) {
    if (typeof config[key] === "string") text[key] = config[key] as string;
    delete clear[key];
  }
  return { clear, text };
}

export async function decryptPlannerText(
  db: D1Database,
  env: Env,
  table: string,
  row: PlannerTextRow,
): Promise<PlannerText> {
  if (row.planner_conv !== 1) return {};
  if (row.planner_enc !== 1) {
    if (!row.planner_text_json) return {};
    try {
      return JSON.parse(row.planner_text_json) as PlannerText;
    } catch {
      return {};
    }
  }
  if (!row.planner_text_enc) return {};
  // getOrCreateDek FICA FORA do try (mesma forma de decryptSectionLabels): ele lança
  // ContentCryptoUnavailableError de propósito quando a KEK sumiu de uma conta que já cifrou, e
  // worker/index.ts converte isso em 503. Dentro do try, o catch abaixo capturava essa recusa e
  // devolvia {} — o texto lateral de matéria/aula/grade voltava VAZIO, indistinguível de campo que
  // a pessoa nunca preencheu. A recusa da camada de baixo não pode ser desfeita aqui.
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return {};
  try {
    const json = await decryptField(row.planner_text_enc, dek, table, row.id, "planner_text");
    return JSON.parse(json) as PlannerText;
  } catch {
    return {};
  }
}

export interface PlannerWriteResult {
  config: Record<string, unknown>;
  plannerConv: number;
  plannerEnc: number;
  plannerTextJson: string | null;
  plannerTextEnc: string | null;
}

/** Toda escrita de config estruturado já nasce convertida. O JSON cifrado é um mapa único por
 * fonte para manter a gravação atômica com a estrutura. */
export async function encryptPlannerConfigForWrite(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  rowId: string,
  config: Record<string, unknown>,
): Promise<PlannerWriteResult> {
  const { clear, text } = splitPlannerConfig(config);
  const json = JSON.stringify(text);
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) {
    return {
      config: clear,
      plannerConv: 1,
      plannerEnc: 0,
      plannerTextJson: json,
      plannerTextEnc: null,
    };
  }
  return {
    config: clear,
    plannerConv: 1,
    plannerEnc: 1,
    plannerTextJson: null,
    plannerTextEnc: await encryptField(json, dek, table, rowId, "planner_text"),
  };
}

export async function decoratePlannerForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: PlannerTextRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (row.planner_conv !== 1) return config;
  const text = await decryptPlannerText(db, env, table, row);
  const decorated: Record<string, unknown> = { ...config };

  if (Array.isArray(config.disciplines)) {
    decorated.disciplines = config.disciplines.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const key = typeof entry.key === "string" ? entry.key : "";
      const personal = objectValue(ownValue(text.disciplines, key));
      const label = typeof personal?.label === "string" ? personal.label : key;
      return { ...entry, label, ...(personal ?? {}) };
    });
  }
  if (Array.isArray(config.classes)) {
    decorated.classes = config.classes.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.classes, id));
      return { ...entry, ...(personal ?? {}) };
    });
  }
  if (Array.isArray(config.periods)) {
    decorated.periods = config.periods.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.periods, id));
      return { ...entry, label: typeof personal?.label === "string" ? personal.label : id };
    });
  }
  if (Array.isArray(config.timetable)) {
    decorated.timetable = config.timetable.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.timetable, id));
      return { ...entry, ...(personal ?? {}) };
    });
  }
  if (typeof text.study_unit_custom === "string") decorated.study_unit_custom = text.study_unit_custom;
  if (typeof text.study_period_custom === "string") decorated.study_period_custom = text.study_period_custom;
  return decorated;
}

/** Composição única para toda leitura de Source: primeiro remonta seções de Tarefas, depois os
 * textos do config estruturado. Cada decorador é no-op quando a linha ainda não foi convertida. */
export async function decorateSourceConfigForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow & PlannerTextRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const withSections = await decorateSectionsForClient(db, env, table, row, config);
  return decoratePlannerForClient(db, env, table, row, withSections);
}
