#!/usr/bin/env node
// scripts/check-dump.mjs: POST-BACKFILL check against a real SQL dump, to run AFTER
// enabling CONTENT_KEK and running the backfill in production (docs/ENCRYPTION.md, Task C).
//
//   Usage: node scripts/check-dump.mjs path/to/export.sql
//
// WHAT THIS SCRIPT DOES
//   Takes the path of an ALREADY EXPORTED .sql (e.g. `wrangler d1 export ... --output export.sql`,
//   run BY HAND by the operator) and scans that file for readable text in columns that
//   should be encrypted (Class C, docs/ENCRYPTION.md): `title`, `body`, `name` of the tables
//   note_pages, agenda_events, sources, categories, scenarios. Heuristic: any NON-empty value
//   in these columns that does not start with the prefix of the encrypted field format (`eutc1.`,
//   shared/fieldCrypto.ts) is reported as suspicious. In practice any readable text there is
//   always suspicious, because the PLAIN column should never carry ciphertext (that lives in the
//   sibling `*_enc` column) or text, only '' once encryption has passed.
//
// WHAT THIS SCRIPT DOES **NOT** DO (limitations, stated without promising more than it delivers)
//   - Does NOT run `wrangler` or touch production. It only reads the local file you already exported.
//   - Is NOT a complete SQL parser: it is regex/tokenizer over INSERT/CREATE TABLE, enough for
//     the format `wrangler d1 export` produces. A very unusual dump may not parse.
//   - For tables whose INSERT does not list the columns explicitly (`INSERT INTO t VALUES (...)`
//     instead of `INSERT INTO t (a,b,c) VALUES (...)`), the script NEEDS the `CREATE TABLE` of that
//     table in the SAME file to know the column order: export WITHOUT `--no-schema`. Without
//     both, the table is skipped with a warning (it does not pretend coverage it lacks).
//   - `agenda_exceptions` ("only this day" title) and `source_items` (note/focus/author/module/body)
//     keep the user's text INSIDE `payload_json`, not in a column of its own: the main check
//     (whole column) does not cover that. There is a SECONDARY, best-effort check that looks
//     for non-empty JSON keys like `"title":"..."` in those blobs. It is regex over text, does not
//     really parse the JSON, and can have false negatives (e.g. a key with unusual escaping).
//   - `sources.config_json` is left OUT on purpose: since 0025 (migrations/0025_tasks_section_id.sql)
//     it only holds IDs (Tasks `sections`/`section_links` became structural references,
//     not text). The label moved to `sources.sections_label_json`/`sections_label_enc`, which THIS
//     script already checks (see TARGET_COLUMNS below).
//   - This is a HEURISTIC for manual post-backfill auditing, not a substitute for the automated
//     acceptance test (tests/dumpWithoutPlaintext.test.ts), which scans ALL columns of ALL
//     tables through real schema introspection, with no fixed list.

import { readFileSync } from "node:fs";

const ENC_PREFIX = "eutc1.";

// Table → Class C PLAIN columns that must be empty (or encrypted in the sibling `_enc` column)
// after the backfill. FIXED, known list: unlike the automated test, this script does not
// discover new columns on its own; it must be updated if a new column joins Class C.
const TARGET_COLUMNS = {
  note_pages: ["title", "body"],
  agenda_events: ["title"],
  // 0025: sections_label_json is the PLAINTEXT pair of sections_label_enc (same pattern as title/title_enc):
  // it holds the {id:label} map of the Tasks sections when NOT encrypted; after the backfill it must
  // be NULL (the text moved to sections_label_enc).
  sources: ["title", "sections_label_json"],
  source_items: ["title"],
  categories: ["name"],
  scenarios: ["name"],
};

// Table → JSON column where user text may live embedded (secondary, best-effort check).
const JSON_BLOB_COLUMNS = {
  agenda_exceptions: ["payload_json"],
  source_items: ["payload_json"],
};
const JSON_TEXT_KEYS = ["title", "note", "focus", "author", "module", "body"];

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const file = process.argv[2];
if (!file) fail("usage: node scripts/check-dump.mjs path/to/export.sql");

let sql;
try {
  sql = readFileSync(file, "utf8");
} catch (e) {
  fail(`could not read "${file}": ${e.message}`);
}

// --- 1) Splits the dump into top-level statements, respecting single-quoted strings ('' = escape)
// and `--` line comments (outside strings). Same technique as tests/helpers/worker.ts.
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

// --- 2) Extracts the content between a BALANCED pair of parentheses starting at `start` (index of the
// first '('), respecting single quotes. Returns { inner, end } where `end` is the index of the closing
// ')' (inclusive).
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
  return null; // unbalanced parentheses: truncated or unusual dump
}

// --- 3) Splits a string by `sep` only at parenthesis level 0, respecting single quotes.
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

// --- 4) One SQL literal (already isolated by splitTopLevel) → JS value (string | number | null).
function parseLiteral(tok) {
  const t = tok.trim();
  if (/^NULL$/i.test(t)) return null;
  if (/^'.*'$/s.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(t)) return t; // number: not of interest as text, but keep it
  if (/^X'[0-9A-Fa-f]*'$/.test(t)) return null; // BLOB hex: no Class C column here is a blob
  return t; // unrecognized token (e.g. function): return raw, better than losing data
}

function stripQuotesIdent(id) {
  return id.trim().replace(/^["'`\[]|["'`\]]$/g, "");
}

// --- Collects CREATE TABLE → column order (fallback for INSERT without a column list) ---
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

// --- Reports an INSERT: table, columns (explicit or via CREATE TABLE), N value tuples ---
const findings = [];
const skippedTables = new Set();

function checkInsert(table, cols, values) {
  const targetCols = TARGET_COLUMNS[table];
  const jsonCols = JSON_BLOB_COLUMNS[table];
  if (!targetCols && !jsonCols) return; // table outside the scope of this check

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
      // best-effort: looks for "key":"non-empty value"; does not really parse JSON.
      const re = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`, "g");
      let m;
      while ((m = re.exec(val))) {
        if (m[1].length > 0) {
          findings.push(
            `${table}.${col} (id≈${idHint}) : nested JSON, key "${key}": "${m[1].slice(0, 60)}${m[1].length > 60 ? "…" : ""}" (best-effort heuristic, check by hand)`,
          );
        }
      }
    }
  }
}

const statements = splitStatements(sql);

// first pass: registers every CREATE TABLE (they may come before OR after the INSERTs,
// depending on how the dump was generated; to be safe, process EVERY CREATE TABLE first).
for (const stmt of statements) {
  if (/^CREATE\s+TABLE/i.test(stmt.trim())) parseCreateTable(stmt);
}

// second pass: processes the INSERTs.
for (const stmt of statements) {
  const s = stmt.trim();
  const m = /^INSERT\s+INTO\s+["'`]?(\w+)["'`]?\s*(\(([^]*?)\))?\s*VALUES\s*([^]+)$/i.exec(s);
  if (!m) continue;
  const table = m[1];
  if (!TARGET_COLUMNS[table] && !JSON_BLOB_COLUMNS[table]) continue; // out of scope, skip quickly

  let cols;
  if (m[3]) {
    cols = splitTopLevel(m[3], ",").map(stripQuotesIdent);
  } else if (tableColumns[table]) {
    cols = tableColumns[table];
  } else {
    if (!skippedTables.has(table)) {
      console.warn(
        `warning: "${table}" has an INSERT without a column list and no CREATE TABLE in the dump: skipping (export without --no-schema, or with explicit columns, to cover this table).`,
      );
      skippedTables.add(table);
    }
    continue;
  }

  // VALUES can carry SEVERAL tuples: (a,b),(c,d),...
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

// --- Report ---
if (findings.length === 0) {
  console.log(`OK: no suspicious value found in the Class C columns checked (${file}).`);
  console.log("Reminder: this is a heuristic over a FIXED set of columns + a best-effort regex");
  console.log("for nested JSON; it does not replace tests/dumpWithoutPlaintext.test.ts (real introspection).");
  process.exit(0);
}

console.log(`FOUND ${findings.length} suspicious value(s) in "${file}":\n`);
for (const f of findings) console.log(`  - ${f}`);
console.log("\nEach line above is text that is NOT in the encrypted field format (eutc1.*) in a column");
console.log("that should be. Check whether the account has already been through the backfill (docs/ENCRYPTION.md).");
process.exit(1);
