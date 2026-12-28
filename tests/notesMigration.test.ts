// tests/notesMigration.test.ts — CONTRATO da migração do Caderno pro cifrado (CHECKLIST_CIFRA
// §B3). É a parte que perde dado se for feita errado, então aqui provamos:
//   • round-trip real (unicode, texto longo, vazio) sobrevive ao ciclo cifrar→commit→ler;
//   • RETOMADA: página já cifrada (mas não comitada) numa "sessão anterior" não é reprocessada,
//     e a migração termina completa mesmo assim;
//   • VERIFICAÇÃO FALHANDO não limpa NADA — nem a página ruim, nem as que já tinham passado;
//   • galho compartilhado (dono) fica de fora do commit (mesmo pacto do worker) sem quebrar a
//     migração inteira; e uma página de OUTRO dono (eu sou 'member') nunca é sequer tentada.
//
// HTTP real contra o Worker (tests/helpers/worker.ts) + a cripto real de src/lib/crypto. O IO
// injetado aqui (`makeIo`) é o mesmo contrato que o adaptador de produção (src/lib/writing.ts)
// implementa — a diferença é só "fetch via api.ts" vs "fetch via h.request".

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import {
  migrateNotesEncryption,
  MigrationVerifyError,
  type MigrationIO,
  type MigratablePage,
} from "../src/lib/crypto/notesMigration";
import { generateMasterKeyBytes, importAesKey, decryptField, encryptField } from "../src/lib/crypto";
import { plainPairHash } from "../shared/plainHash";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

interface WirePage {
  id: string;
  title: string;
  body: string;
  title_enc: string | null;
  body_enc: string | null;
  enc: boolean;
  shared_role?: "owner" | "member";
}

/** O MESMO contrato que src/lib/writing.ts vai implementar em produção: lista só o que EU posso
 *  cifrar (nunca um nó de outra conta onde sou convidado — o worker recusaria e a exceção crua
 *  derrubaria a migração inteira sem o erro nomeado que o resto do fluxo espera). */
function makeIo(user: TestUser): MigrationIO {
  return {
    async listPages(): Promise<MigratablePage[]> {
      const r = await h.request(user.token, "GET", "/api/writing");
      const pages = r.json.pages as WirePage[];
      return pages
        .filter((p) => p.shared_role !== "member")
        .map((p) => ({
          id: p.id,
          title: p.title,
          body: p.body,
          title_enc: p.title_enc,
          body_enc: p.body_enc,
          enc: p.enc,
        }));
    },
    async writeCipher(id, title_enc, body_enc) {
      const r = await h.request(user.token, "PATCH", `/api/writing/${id}`, { title_enc, body_enc });
      if (r.status !== 200) throw new Error(`writeCipher falhou: ${r.status}`);
    },
    async commit(pages) {
      const r = await h.request(user.token, "POST", "/api/writing/enc/commit", { pages });
      if (r.status !== 200) throw new Error(`commit falhou: ${r.status}`);
      return { committed: r.json.committed as number, skipped_changed: r.json.skipped_changed as string[] };
    },
  };
}

async function mkPage(user: TestUser, title: string, body: string): Promise<string> {
  const r = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
  expect(r.status).toBe(201);
  return r.json.page.id as string;
}

async function pageRow(user: TestUser, id: string): Promise<WirePage> {
  const r = await h.request(user.token, "GET", "/api/writing");
  return (r.json.pages as WirePage[]).find((p) => p.id === id)!;
}

describe("migração do Caderno · round-trip completo", () => {
  it("unicode, texto longo e página vazia sobrevivem ao ciclo cifrar → verificar → commit → ler", async () => {
    const user = await h.createUser("Migra");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const long = "α".repeat(5000) + "\n" + "conteúdo longo ".repeat(500);
    const idUnicode = await mkPage(user, "日本語タイトル 🎌", "emoji 🚀 acentuação ção, ñ, ü — tudo junto.");
    const idLong = await mkPage(user, "Texto longo", long);
    const idEmpty = await mkPage(user, "", "");

    const result = await migrateNotesEncryption(makeIo(user), key);
    expect(result.committed).toBe(3);

    for (const [id, title, body] of [
      [idUnicode, "日本語タイトル 🎌", "emoji 🚀 acentuação ção, ñ, ü — tudo junto."],
      [idLong, "Texto longo", long],
      [idEmpty, "", ""],
    ] as const) {
      const row = await pageRow(user, id);
      expect(row.enc, `enc=1 depois do commit (${id})`).toBe(true);
      expect(row.title, "claro esvaziado").toBe("");
      expect(row.body, "claro esvaziado").toBe("");
      const decTitle = row.title_enc ? await decryptField(row.title_enc, key, id, "title") : "";
      const decBody = row.body_enc ? await decryptField(row.body_enc, key, id, "body") : "";
      expect(decTitle).toBe(title);
      expect(decBody).toBe(body);
    }
  });

  it("RETOMADA: página já cifrada numa 'sessão anterior' (title_enc presente, enc=0) não é reprocessada, e a migração termina completa", async () => {
    const user = await h.createUser("Retoma");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const idJaCifrada = await mkPage(user, "Já cifrada antes", "corpo que sobreviveu a uma aba fechada");
    const idAindaClara = await mkPage(user, "Ainda clara", "nunca foi tocada");

    // simula o fim de uma sessão anterior: cifrou e gravou, mas a aba fechou antes do commit
    const preTitleEnc = await encryptField("Já cifrada antes", key, idJaCifrada, "title");
    const preBodyEnc = await encryptField("corpo que sobreviveu a uma aba fechada", key, idJaCifrada, "body");
    await makeIo(user).writeCipher(idJaCifrada, preTitleEnc, preBodyEnc);

    const antes = await pageRow(user, idJaCifrada);
    expect(antes.enc).toBe(false);
    expect(antes.title, "claro ainda intacto (rede de segurança)").toBe("Já cifrada antes");

    const result = await migrateNotesEncryption(makeIo(user), key);
    expect(result.committed).toBe(2); // as DUAS terminam comitadas, mesmo a que já vinha cifrada

    const depoisJa = await pageRow(user, idJaCifrada);
    const depoisClara = await pageRow(user, idAindaClara);
    expect(depoisJa.enc).toBe(true);
    expect(depoisJa.title).toBe("");
    expect(depoisClara.enc).toBe(true);
    expect(depoisClara.title).toBe("");
    expect(await decryptField(depoisJa.title_enc!, key, idJaCifrada, "title")).toBe("Já cifrada antes");
  });
});

describe("migração do Caderno · verificação falhando NÃO limpa nada", () => {
  it("uma página com ciphertext corrompido aborta a migração INTEIRA; o claro de TODAS as páginas (inclusive as boas) sobrevive intacto", async () => {
    const user = await h.createUser("Corrompe");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const idBoa1 = await mkPage(user, "Boa 1", "conteúdo 1");
    const idBoa2 = await mkPage(user, "Boa 2", "conteúdo 2");
    const idRuim = await mkPage(user, "Vai corromper", "esse corpo não pode sumir");

    // simula corrupção/crash: title_enc gravado com uma chave DIFERENTE da que a migração vai usar
    // (mesmo efeito de um payload corrompido — a autenticação do GCM falha no unwrap)
    const outraKey = await importAesKey(generateMasterKeyBytes());
    const titleEncRuim = await encryptField("Vai corromper", outraKey, idRuim, "title");
    const bodyEncRuim = await encryptField("esse corpo não pode sumir", outraKey, idRuim, "body");
    await makeIo(user).writeCipher(idRuim, titleEncRuim, bodyEncRuim);

    await expect(migrateNotesEncryption(makeIo(user), key)).rejects.toBeInstanceOf(MigrationVerifyError);

    // NADA foi comitado — nem a página ruim, nem as boas (o commit só roda depois de TODA a
    // verificação passar; a Boa 1/2 já tinham sido cifradas com sucesso na passada 1, mas como
    // a verificação abortou antes do commit, o claro delas TAMBÉM continua intacto)
    for (const id of [idBoa1, idBoa2, idRuim]) {
      const row = await pageRow(user, id);
      expect(row.enc, `${id} não foi comitada`).toBe(false);
    }
    const boa1 = await pageRow(user, idBoa1);
    const boa2 = await pageRow(user, idBoa2);
    const ruim = await pageRow(user, idRuim);
    expect(boa1.title).toBe("Boa 1");
    expect(boa1.body).toBe("conteúdo 1");
    expect(boa2.title).toBe("Boa 2");
    expect(boa2.body).toBe("conteúdo 2");
    expect(ruim.title, "claro da própria página ruim também sobrevive").toBe("Vai corromper");
    expect(ruim.body).toBe("esse corpo não pode sumir");

    // e o ciphertext ruim continua lá, do jeito que estava — uma tentativa NOVA (depois de
    // consertar a causa raiz) reprocessaria exatamente essa página na verificação, não teria
    // como "esconder" a corrupção silenciosamente.
    expect(ruim.title_enc).toBe(titleEncRuim);
  });
});

describe("migração do Caderno · compartilhamento não quebra nem vaza", () => {
  it("dono: página pessoal termina comitada; a pasta compartilhada fica de fora (mesmo pacto do /enc/commit) sem abortar a migração", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Convidado");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const pessoal = await mkPage(owner, "Diário pessoal", "só meu");
    const folder = (await h.request(owner.token, "POST", "/api/writing", { kind: "folder", title: "Compartilhada" }))
      .json.page.id as string;
    await h.db
      .prepare("INSERT INTO note_page_members (note_page_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(folder, member.id)
      .run();

    const result = await migrateNotesEncryption(makeIo(owner), key);
    // só a página pessoal foi comitada — a pasta compartilhada (mesmo cifrada com sucesso na
    // verificação) fica de fora, porque o /enc/commit do worker a exclui de propósito.
    expect(result.committed).toBe(1);

    const rowPessoal = await pageRow(owner, pessoal);
    expect(rowPessoal.enc).toBe(true);
    expect(rowPessoal.title).toBe("");

    const rowFolder = await pageRow(owner, folder);
    expect(rowFolder.enc, "pasta compartilhada NUNCA é comitada — o dono não perde acesso").toBe(false);
    expect(rowFolder.title, "claro da pasta compartilhada sobrevive").toBe("Compartilhada");
  });

  it("convidado (member): a página de OUTRO dono nunca é sequer tentada — listPages() filtra shared_role='member'", async () => {
    const owner = await h.createUser("Dono2");
    const member = await h.createUser("Convidado2");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const pageId = await mkPage(owner, "Nota do dono", "texto do dono");
    await h.db
      .prepare("INSERT INTO note_page_members (note_page_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(pageId, member.id)
      .run();

    // confere a premissa: a nota de outra conta REALMENTE aparece na lista do convidado...
    const list = await makeIo(member).listPages();
    expect(list.find((p) => p.id === pageId)).toBeUndefined(); // ...mas o filtro já a tirou

    // migrar pro convidado (0 páginas próprias) não toca em nada do dono e não quebra
    const result = await migrateNotesEncryption(makeIo(member), key);
    expect(result.committed).toBe(0);

    const rowDono = await pageRow(owner, pageId);
    expect(rowDono.enc).toBe(false);
    expect(rowDono.title).toBe("Nota do dono"); // intacto — o convidado nunca tentou cifrar
  });
});

// CHECKLIST_CIFRA falha #10 — o bug REAL que existia antes desta guarda: aba A cifra a versão X;
// ANTES do commit, outro dispositivo salva a versão Y em claro (enc ainda é 0, PATCH comum
// aceita); sem CAS, o commit apagava o claro cegamente e Y morria. Testado no nível do endpoint
// (não via migrateNotesEncryption) porque a corrida acontece ENTRE cifrar e comitar — uma janela
// que só existe fora de uma chamada síncrona única da função de migração.
describe("migração do Caderno · CAS na comitagem (falha #10, o bug real)", () => {
  it("conteúdo mudado por outro dispositivo ENTRE cifrar e comitar não é apagado; sobrevive e a página aparece em skipped_changed", async () => {
    const user = await h.createUser("Corrida");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const id = await mkPage(user, "Original", "Y1");

    // Aba A cifra a versão Y1 (a que existe agora) e guarda o hash do que cifrou.
    const titleEnc = await encryptField("Original", key, id, "title");
    const bodyEnc = await encryptField("Y1", key, id, "body");
    await makeIo(user).writeCipher(id, titleEnc, bodyEnc);
    const hashY1 = await plainPairHash("Original", "Y1");

    // Simula OUTRO dispositivo salvando por cima em claro (enc ainda 0 → o PATCH comum aceita) —
    // exatamente o passo 2 do cenário do bug.
    const outroDispositivo = await h.request(user.token, "PATCH", `/api/writing/${id}`, { body: "Y2" });
    expect(outroDispositivo.status).toBe(200);

    // Aba A chama o commit com o hash de Y1 (o que ela cifrou) — o worker recalcula o hash do que
    // está gravado AGORA (Original+Y2) e recusa, porque não bate mais.
    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id, plain_sha256: hashY1 }],
    });
    expect(commit.status).toBe(200);
    expect(commit.json.committed).toBe(0);
    expect(commit.json.skipped_changed).toEqual([id]);

    const row = await pageRow(user, id);
    expect(row.enc, "NÃO foi comitada — estado íntegro, o leitor usa o claro").toBe(false);
    expect(row.body, "Y2 sobreviveu — é exatamente o dado que o bug antigo destruía").toBe("Y2");
    expect(row.title_enc, "ciphertext velho (de Y1) continua lá, intocado").toBe(titleEnc);
  });

  it("sem interferência de outro dispositivo, o commit limpa normalmente (caminho feliz não quebrou)", async () => {
    const user = await h.createUser("SemCorrida");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);
    const id = await mkPage(user, "Calma", "sem pressa");

    const titleEnc = await encryptField("Calma", key, id, "title");
    const bodyEnc = await encryptField("sem pressa", key, id, "body");
    await makeIo(user).writeCipher(id, titleEnc, bodyEnc);
    const hash = await plainPairHash("Calma", "sem pressa");

    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id, plain_sha256: hash }],
    });
    expect(commit.json.committed).toBe(1);
    expect(commit.json.skipped_changed).toEqual([]);

    const row = await pageRow(user, id);
    expect(row.enc).toBe(true);
    expect(row.title).toBe("");
    expect(row.body).toBe("");
  });

  it("retomada de ponta a ponta: skipped_changed vira pending; uma 2ª passada com forceReencrypt fecha com o conteúdo NOVO", async () => {
    const user = await h.createUser("Retomada10");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const id = await mkPage(user, "Nota", "Y1");
    const outraPagina = await mkPage(user, "Intocada", "nunca muda");

    // 1ª passada: cifra as duas com o conteúdo de agora (Y1).
    const primeira = await migrateNotesEncryption(makeIo(user), key);
    expect(primeira.committed).toBe(2);
    expect(primeira.pending).toEqual([]);

    // Mas o commit real da "Nota" já saiu do banco (claro apagado) — pra montar a corrida de novo
    // sem um commit já feito, simula a partir de UMA página que ainda tem ciphertext pendente:
    // volta a cifrar por baixo (como se fosse uma 2ª tentativa que ainda não comitou) e aí sim
    // muda o claro por outra via antes de comitar.
    const id2 = await mkPage(user, "Nota2", "Z1");
    const titleEnc = await encryptField("Nota2", key, id2, "title");
    const bodyEnc = await encryptField("Z1", key, id2, "body");
    await makeIo(user).writeCipher(id2, titleEnc, bodyEnc);
    await h.request(user.token, "PATCH", `/api/writing/${id2}`, { body: "Z2" });

    // commit direto com o hash velho (Z1) — recusado, pending relata a página.
    const hashZ1 = await plainPairHash("Nota2", "Z1");
    const commitVelho = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id: id2, plain_sha256: hashZ1 }],
    });
    expect(commitVelho.json.skipped_changed).toEqual([id2]);
    const pending = commitVelho.json.skipped_changed as string[];

    // 2ª passada da migração, forçando recifra SÓ da página pendente — sem isso, comparar o
    // ciphertext velho (Z1) contra o claro novo (Z2) pareceria corrupção e abortaria tudo.
    const segunda = await migrateNotesEncryption(makeIo(user), key, undefined, { forceReencrypt: pending });
    expect(segunda.committed).toBe(1);
    expect(segunda.pending).toEqual([]);

    const row2 = await pageRow(user, id2);
    expect(row2.enc).toBe(true);
    expect(row2.title).toBe("");
    expect(row2.body).toBe("");
    expect(await decryptField(row2.title_enc!, key, id2, "title")).toBe("Nota2");
    expect(await decryptField(row2.body_enc!, key, id2, "body")).toBe("Z2"); // o NOVO conteúdo, não Z1

    // e a página que nunca mudou não foi tocada de novo pela 2ª passada
    const outra = await pageRow(user, outraPagina);
    expect(outra.enc).toBe(true);
  });
});
