#!/usr/bin/env node
// scripts/resgate-cifra.mjs — o dia ruim. A CONTENT_KEK operacional se perdeu; este script usa a
// chave PRIVADA do cofre para reabrir as DEKs e re-fechá-las com uma KEK nova.
//
// PROJETADO PARA FUNCIONAR QUANDO NADA MAIS ESTÁ FUNCIONANDO:
// Node puro, zero dependência de npm, zero rede obrigatória. Lê dois arquivos, escreve SQL na
// saída padrão. Não fala com a Cloudflare, não precisa de `wrangler login`, não precisa que o
// Worker esteja no ar. Se este repositório sumir, o procedimento cabe no cabeçalho deste arquivo.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// PROCEDIMENTO
//
// 1 · Exporte as chaves (o CONTEÚDO não é preciso — só a tabela de chaves):
//
//       npx wrangler d1 execute eutimea --remote --json \
//         --command "SELECT id, wrapped_key_rescue, rescue_fp FROM content_keys" > chaves.json
//
//    Sem acesso à Cloudflare? Um dump do backup serve: abra o .eutb com
//    `node scripts/backup-sealed.mjs open`, ou decifre o .enc com `decryptBackup` de
//    scripts/backup-files.mjs, e extraia as mesmas colunas.
//
// 2 · Traga a chave privada do cofre para um arquivo. Confira a impressão digital ANTES:
//    ela está anotada junto da chave e é impressa por este script no passo 3.
//
// 3 · Rode:
//
//       node scripts/resgate-cifra.mjs --privada=chave-privada.txt --chaves=chaves.json > resgate.sql
//
//    O SQL vai para `resgate.sql`. A KEK NOVA é impressa no ERRO PADRÃO, de propósito: assim ela
//    não cai dentro do arquivo redirecionado, que é o único que você vai querer manipular depois.
//
// 4 · Ponha a KEK nova no ar ANTES de aplicar o SQL:
//
//       npx wrangler secret put CONTENT_KEK      (cole a chave nova)
//
// 5 · Aplique o SQL:
//
//       npx wrangler d1 execute eutimea --remote --file=resgate.sql
//
// 6 · Confirme, e só então respire:
//
//       npx wrangler d1 execute eutimea --remote --command \
//         "SELECT kek_version, COUNT(*) FROM content_keys GROUP BY kek_version"
//       # abra o app e LEIA uma nota. "O SQL aplicou" não é prova; ler é.
//
// 7 · Apague `chave-privada.txt`, `chaves.json` e `resgate.sql` da máquina. A privada volta pro
//    cofre — ela continua sendo o resgate do PRÓXIMO dia ruim, e este procedimento não a gasta.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// O QUE ESTE SCRIPT NÃO FAZ, DE PROPÓSITO
//   • não decifra conteúdo — ele mexe em CHAVES, nunca em texto de ninguém;
//   • não fala com a Cloudflare — quem aplica o SQL é você, olhando;
//   • não apaga nada — o UPDATE troca `wrapped_key` e o embrulho de resgate fica intacto;
//   • não gasta a chave de resgate — ela serve de novo, e de novo.
//
// O round-trip inteiro deste caminho é provado em tests/kekResgate.test.ts. Se aquele teste for
// apagado, este script vira uma promessa.

import { readFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const arg = (nome) => {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado ? achado.slice(nome.length + 3) : null;
};

const caminhoPrivada = arg("privada");
const caminhoChaves = arg("chaves");
if (!caminhoPrivada || !caminhoChaves) {
  console.error("uso: node scripts/resgate-cifra.mjs --privada=<arquivo> --chaves=<arquivo.json>");
  console.error("     (o cabeçalho deste arquivo tem o procedimento completo, passo a passo)");
  process.exit(1);
}

const b64 = (buf) => Buffer.from(buf).toString("base64");
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const deB64u = (s) => Buffer.from(s, "base64url");

// ── a privada ──────────────────────────────────────────────────────────────────────────────
// Aceita o blob cru (como o gerar-chave-resgate.mjs imprime) ou colado com PEM/quebras de linha —
// num dia ruim ninguém deveria brigar com formatação.
const bruto = readFileSync(caminhoPrivada, "utf8")
  .replace(/-----[A-Z ]+-----/g, "")
  .replace(/\s+/g, "");
let privada;
try {
  privada = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(bruto, "base64"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"],
  );
} catch (e) {
  console.error(`\n✗ a chave privada não importou: ${e.message}`);
  console.error("  confira se o arquivo tem o blob completo do gerar-chave-resgate.mjs.\n");
  process.exit(1);
}

// ── as chaves embrulhadas ──────────────────────────────────────────────────────────────────
const cru = JSON.parse(readFileSync(caminhoChaves, "utf8"));
// `wrangler --json` devolve [{ results: [...] }]; um array solto também serve.
const linhas = Array.isArray(cru) ? (cru[0]?.results ?? cru) : (cru.results ?? cru.rows ?? []);
if (!Array.isArray(linhas) || linhas.length === 0) {
  console.error("\n✗ nenhuma linha de content_keys no arquivo de chaves.\n");
  process.exit(1);
}

// ── a KEK nova ─────────────────────────────────────────────────────────────────────────────
const kekNova = crypto.getRandomValues(new Uint8Array(32));
const kekNovaB64 = b64(kekNova);
const kekCrypto = await crypto.subtle.importKey("raw", kekNova, { name: "AES-GCM" }, false, ["encrypt"]);

// ── o resgate ──────────────────────────────────────────────────────────────────────────────
const escapa = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = [];
let abertas = 0;
let semResgate = 0;
const falhas = [];
const impressoes = new Set();

for (const linha of linhas) {
  const envelope = linha.wrapped_key_rescue;
  if (!envelope) {
    // linha que o backfill nunca alcançou. Não é erro deste script; é uma lacuna anterior — e
    // esconder isso seria o pior serviço possível hoje.
    semResgate++;
    continue;
  }
  if (linha.rescue_fp) impressoes.add(linha.rescue_fp);

  const [prefixo, ct] = String(envelope).split(".");
  if (prefixo !== "eutr1") {
    falhas.push(`${linha.id}: formato ${prefixo}`);
    continue;
  }

  let dek;
  try {
    dek = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privada, deB64u(ct)));
  } catch {
    falhas.push(`${linha.id}: a privada não abriu (par errado?)`);
    continue;
  }

  // re-fecha no formato operacional: eutk1.<iv>.<ct>, AES-GCM. Idêntico ao worker/lib/contentCrypto.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const novo = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kekCrypto, dek));
  dek.fill(0); // a DEK em claro não sobrevive a esta volta do laço

  sql.push(
    `UPDATE content_keys SET wrapped_key = ${escapa(`eutk1.${b64u(iv)}.${b64u(novo)}`)}, ` +
      `kek_version = kek_version + 1 WHERE id = ${escapa(linha.id)};`,
  );
  abertas++;
}

process.stdout.write(
  `-- resgate da cifra do eutimea — ${abertas} chave(s) re-embrulhada(s)\n` +
    `-- A KEK NOVA foi impressa no erro padrão. Ponha-a no ar ANTES de aplicar este arquivo.\n` +
    `-- Aplicar sem a chave nova no Worker deixa o app sem conseguir abrir nada.\n\n` +
    sql.join("\n") +
    "\n",
);

const linha = "─".repeat(78);
console.error(`
${linha}
 RESGATE — ${abertas} de ${linhas.length} chave(s) reabertas
${linha}
 impressão(ões) digital(is) nas linhas: ${[...impressoes].join(", ") || "(nenhuma registrada)"}
${semResgate > 0 ? ` ⚠ ${semResgate} linha(s) SEM envelope de resgate — o backfill nunca as alcançou.\n   Essas contas dependem da KEK antiga. Se ela existir em algum lugar, use-a nelas.\n` : ""}${falhas.length > 0 ? ` ✗ ${falhas.length} falha(s):\n${falhas.map((f) => `   ${f}`).join("\n")}\n` : ""}
 KEK NOVA (passo 4 — \`npx wrangler secret put CONTENT_KEK\`):

   ${kekNovaB64}

 Ordem que importa: a chave nova entra no ar ANTES do SQL. O contrário deixa o app
 com linhas que nenhuma chave viva abre.

 E o passo 6 não é "o SQL aplicou": é ABRIR O APP E LER UMA NOTA.
${linha}
`);
