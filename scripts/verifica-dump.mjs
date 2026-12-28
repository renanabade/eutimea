#!/usr/bin/env node
// scripts/verifica-dump.mjs — verificação PÓS-BACKFILL contra um dump SQL real, pra rodar DEPOIS
// de ligar CONTENT_KEK e rodar o backfill em produção (docs/ENCRYPTION.md, Tarefa C).
//
//   Uso:  node scripts/verifica-dump.mjs caminho/para/export.sql
//
// O QUE ESTE SCRIPT FAZ
//   Recebe o caminho de um .sql JÁ EXPORTADO (ex.: `wrangler d1 export ... --output export.sql`,
//   rodado à MÃO por quem opera) e varre esse arquivo em busca de texto legível nas colunas que
//   deveriam estar cifradas (Classe C, docs/ENCRYPTION.md): `title`, `body`, `name` das tabelas
//   note_pages, agenda_events, sources, categories, scenarios. Heurística: qualquer valor NÃO
//   vazio nessas colunas que não começa com o prefixo do formato de campo cifrado (`eutc1.`,
//   shared/fieldCrypto.ts) é reportado como suspeito — na prática, qualquer texto legível ali é
//   sempre suspeito, porque a coluna PLANA nunca deveria carregar ciphertext (isso mora na coluna
//   `*_enc` irmã) nem texto — só '' depois que a cifra passou.
//
// O QUE ESTE SCRIPT **NÃO** FAZ (limitações, ditas sem prometer mais do que entrega)
//   - NÃO executa `wrangler` nem toca produção. Só lê o arquivo local que você já exportou.
//   - NÃO é um parser SQL completo — é regex/tokenizer sobre INSERT/CREATE TABLE, o suficiente
//     pro formato que `wrangler d1 export` produz. Um dump muito fora do padrão pode não parsear.
//   - Pra tabelas cujo INSERT não lista as colunas explicitamente (`INSERT INTO t VALUES (...)`,
//     em vez de `INSERT INTO t (a,b,c) VALUES (...)`), o script PRECISA do `CREATE TABLE` da mesma
//     tabela no MESMO arquivo pra saber a ordem das colunas — exporte SEM `--no-schema`. Sem os
//     dois, a tabela é pulada com um aviso (não finge cobertura que não tem).
//   - `agenda_exceptions` (título "só este dia") e `source_items` (note/focus/author/module/body)
//     guardam o texto do usuário DENTRO de `payload_json`, não numa coluna própria — o check
//     principal (coluna inteira) não cobre isso. Há uma checagem SECUNDÁRIA, best-effort, que
//     procura chaves JSON tipo `"title":"..."` não-vazias nesses blobs — é regex sobre texto, não
//     parseia o JSON de verdade, e pode ter falso-negativo (ex.: chave com escape incomum).
//   - `sources.config_json` fica DE FORA de propósito: desde 0025 (migrations/0025_tasks_section_id.sql)
//     ele só guarda IDs (`sections`/`section_links` de Tarefas viraram referências estruturais,
//     não texto) — o rótulo saiu pra `sources.sections_label_json`/`sections_label_enc`, que ESTE
//     script já verifica (ver TARGET_COLUMNS abaixo).
//   - Isto é uma HEURÍSTICA de auditoria manual pós-backfill, não um substituto do teste de aceite
//     automatizado (tests/dumpSemTextoClaro.test.ts), que varre TODAS as colunas de TODAS as
//     tabelas por introspecção real do schema, sem lista fixa.

import { readFileSync } from "node:fs";

const ENC_PREFIX = "eutc1.";

// Tabela → colunas PLANAS de Classe C que devem estar vazias (ou cifradas na coluna `_enc` irmã)
// depois do backfill. Lista FIXA e conhecida — ao contrário do teste automatizado, este script
// não descobre colunas novas sozinho; precisa ser atualizado se uma coluna nova entrar na Classe C.
const TARGET_COLUMNS = {
  note_pages: ["title", "body"],
  agenda_events: ["title"],
  // 0025: sections_label_json é o par CLARO de sections_label_enc (mesmo padrão de title/title_enc)
  // — guarda o mapa {id:label} das seções de Tarefas quando NÃO cifrado; depois do backfill deve
  // estar NULL (o texto migrou pra sections_label_enc).
  sources: ["title", "sections_label_json"],
  source_items: ["title"],
  categories: ["name"],
  scenarios: ["name"],
};

// Tabela → coluna JSON onde texto do usuário pode morar embutido (checagem secundária, best-effort).
const JSON_BLOB_COLUMNS = {
  agenda_exceptions: ["payload_json"],
  source_items: ["payload_json"],
};
const JSON_TEXT_KEYS = ["title", "note", "focus", "author", "module", "body"];

function fail(msg) {
  console.error(`erro: ${msg}`);
  process.exit(1);
}

const file = process.argv[2];
if (!file) fail("uso: node scripts/verifica-dump.mjs caminho/para/export.sql");

let sql;
try {
  sql = readFileSync(file, "utf8");
} catch (e) {
  fail(`não consegui ler "${file}": ${e.message}`);
}

// --- 1) Quebra o dump em statements top-level, respeitando strings entre aspas simples ('' = escape)
// e comentários `--` de linha (fora de string). Mesma técnica de tests/helpers/worker.ts.
function splitStatements(raw) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const n = raw[i + 1];
    if (inStr) {
      out += c;
      if (c === "'") {
        if (n === "'") {
          out += n;
          i++;
        } else inStr = false;
      }
      continue;
    }
    if (c === "'") {
      inStr = true;
      out += c;
      continue;
    }
    if (c === "-" && n === "-") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    out += c;
  }
  return out
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

// --- 2) Extrai o conteúdo entre um par de parênteses BALANCEADO a partir de `start` (índice do
// primeiro '('), respeitando aspas simples. Devolve { inner, end } onde `end` é o índice do ')'
// de fechamento (inclusive).
function extractBalanced(str, start) {
  if (str[start] !== "(") return null;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < str.length; i++) {
    const c = str[i];
    if (inStr) {
      if (c === "'") {
        if (str[i + 1] === "'") {
          i++;
          continue;
        }
        inStr = false;
      }
      continue;
    }
    if (c === "'") {
      inStr = true;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return { inner: str.slice(start + 1, i), end: i };
    }
  }
  return null; // parênteses desbalanceados — dump truncado ou fora do padrão
}

// --- 3) Divide uma string por `sep` só no nível 0 de parênteses, respeitando aspas simples.
function splitTopLevel(str, sep) {
  const parts = [];
  let depth = 0;
  let inStr = false;
  let cur = "";
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (inStr) {
      cur += c;
      if (c === "'") {
        if (str[i + 1] === "'") {
          cur += str[++i];
          continue;
        }
        inStr = false;
      }
      continue;
    }
    if (c === "'") {
      inStr = true;
      cur += c;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === sep && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

// --- 4) Um literal SQL (já isolado por splitTopLevel) → valor JS (string | number | null).
function parseLiteral(tok) {
  const t = tok.trim();
  if (/^NULL$/i.test(t)) return null;
  if (/^'.*'$/s.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(t)) return t; // número — não nos interessa como texto, mas preserva
  if (/^X'[0-9A-Fa-f]*'$/.test(t)) return null; // BLOB hex — nenhuma coluna Classe C é blob aqui
  return t; // token não reconhecido (ex.: função) — devolve cru, melhor que perder o dado
}

function stripQuotesIdent(id) {
  return id.trim().replace(/^["'`\[]|["'`\]]$/g, "");
}

// --- Coleta CREATE TABLE → ordem das colunas (fallback pra INSERT sem lista de colunas) --------
const tableColumns = {}; // tableName -> [colName, ...]

function parseCreateTable(stmt) {
  const m = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?(\w+)["'`]?\s*\(/i.exec(stmt);
  if (!m) return;
  const table = m[1];
  const openIdx = stmt.indexOf("(", m[0].length - 1);
  const bal = extractBalanced(stmt, openIdx);
  if (!bal) return;
  const defs = splitTopLevel(bal.inner, ",");
  const cols = [];
  const CONSTRAINT_KEYWORDS = /^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i;
  for (const def of defs) {
    const trimmed = def.trim();
    if (!trimmed || CONSTRAINT_KEYWORDS.test(trimmed)) continue;
    const colMatch = /^["'`]?(\w+)["'`]?\s/.exec(trimmed);
    if (colMatch) cols.push(colMatch[1]);
  }
  if (cols.length) tableColumns[table] = cols;
}

// --- Reporta um INSERT: table, colunas (explícitas ou via CREATE TABLE), N tuplas de valores ----
const findings = [];
const skippedTables = new Set();

function checkInsert(table, cols, values) {
  const targetCols = TARGET_COLUMNS[table];
  const jsonCols = JSON_BLOB_COLUMNS[table];
  if (!targetCols && !jsonCols) return; // tabela fora do escopo desta verificação

  const row = {};
  cols.forEach((c, i) => {
    row[c] = values[i];
  });
  const idHint = row.id ?? row.user_id ?? "?";

  for (const col of targetCols ?? []) {
    if (!(col in row)) continue;
    const val = row[col];
    if (typeof val !== "string" || val.length === 0) continue;
    if (!val.startsWith(ENC_PREFIX)) {
      findings.push(`${table}.${col} (id≈${idHint}): "${val.slice(0, 60)}${val.length > 60 ? "…" : ""}"`);
    }
  }

  for (const col of jsonCols ?? []) {
    if (!(col in row)) continue;
    const val = row[col];
    if (typeof val !== "string" || val.length === 0) continue;
    for (const key of JSON_TEXT_KEYS) {
      // best-effort: procura "chave":"valor não-vazio" — não faz parse de JSON de verdade.
      const re = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`, "g");
      let m;
      while ((m = re.exec(val))) {
        if (m[1].length > 0) {
          findings.push(
            `${table}.${col} (id≈${idHint}) — JSON aninhado, chave "${key}": "${m[1].slice(0, 60)}${m[1].length > 60 ? "…" : ""}" (heurística best-effort, confira à mão)`,
          );
        }
      }
    }
  }
}

const statements = splitStatements(sql);

// primeira passada: registra todos os CREATE TABLE (podem vir antes OU depois dos INSERTs,
// dependendo de como o dump foi gerado — por segurança, processa TODO CREATE TABLE primeiro).
for (const stmt of statements) {
  if (/^CREATE\s+TABLE/i.test(stmt.trim())) parseCreateTable(stmt);
}

// segunda passada: processa os INSERT.
for (const stmt of statements) {
  const s = stmt.trim();
  const m = /^INSERT\s+INTO\s+["'`]?(\w+)["'`]?\s*(\(([^]*?)\))?\s*VALUES\s*([^]+)$/i.exec(s);
  if (!m) continue;
  const table = m[1];
  if (!TARGET_COLUMNS[table] && !JSON_BLOB_COLUMNS[table]) continue; // fora do escopo, ignora rápido

  let cols;
  if (m[3]) {
    cols = splitTopLevel(m[3], ",").map(stripQuotesIdent);
  } else if (tableColumns[table]) {
    cols = tableColumns[table];
  } else {
    if (!skippedTables.has(table)) {
      console.warn(
        `aviso: "${table}" tem INSERT sem lista de colunas e nenhum CREATE TABLE encontrado no dump — pulando (exporte sem --no-schema, ou com colunas explícitas, pra cobrir esta tabela).`,
      );
      skippedTables.add(table);
    }
    continue;
  }

  // VALUES pode trazer VÁRIAS tuplas: (a,b),(c,d),...
  const valuesBlob = m[4].trim().replace(/;$/, "");
  let idx = 0;
  while (idx < valuesBlob.length) {
    while (idx < valuesBlob.length && /[\s,]/.test(valuesBlob[idx])) idx++;
    if (valuesBlob[idx] !== "(") break;
    const bal = extractBalanced(valuesBlob, idx);
    if (!bal) break;
    const literals = splitTopLevel(bal.inner, ",").map(parseLiteral);
    checkInsert(table, cols, literals);
    idx = bal.end + 1;
  }
}

// --- Relatório ------------------------------------------------------------------------------
if (findings.length === 0) {
  console.log(`OK — nenhum valor suspeito encontrado nas colunas de Classe C verificadas (${file}).`);
  console.log("Lembrete: isto é uma heurística sobre um conjunto FIXO de colunas + um regex best-effort");
  console.log("pra JSON aninhado — não substitui tests/dumpSemTextoClaro.test.ts (introspecção real).");
  process.exit(0);
}

console.log(`ENCONTRADO ${findings.length} valor(es) suspeito(s) em "${file}":\n`);
for (const f of findings) console.log(`  - ${f}`);
console.log("\nCada linha acima é texto que NÃO está no formato de campo cifrado (eutc1.*) numa coluna");
console.log("que deveria estar. Confira se a conta correspondente já passou pelo backfill (docs/ENCRYPTION.md).");
process.exit(1);
