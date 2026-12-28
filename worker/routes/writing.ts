// worker/routes/writing.ts — "Escrever": CRUD da árvore pasta→página (note_pages).
// Escopo user_id em todo query (CONTRACTS §9). A UI reusa a superfície de autosave do note;
// aqui o body persiste direto na linha (PATCH com debounce do cliente).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { noteImageUploadSchema } from "../../shared/noteImages";
import { readNoteImage, saveNoteImage } from "../writing/images";
import type { AppBindings, Env } from "../env";
import type { NotePage, NotePageMember } from "../../shared/types";
import { createNotePageSchema, updateNotePageSchema, encCommitSchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";
import { plainPairHash } from "../../shared/plainHash";
import { noteAccess } from "../lib/access";
import { getOrCreateDek, encryptField, decryptField } from "../lib/contentCrypto";
import { creditWritingDay, writesBody } from "../writing/days";

export const writingRoutes = new Hono<AppBindings>();

// Imagens do Caderno (CONTRACTS §20): o corpo da página guarda só a referência `[[image:ID]]`.
writingRoutes.get("/images/:imageId", async (c) => {
  const image = await readNoteImage(c.env, c.var.userId, c.req.param("imageId"));
  if (!image) return c.json({ error: "not_found" }, 404);
  return new Response(image.body, {
    headers: {
      "Content-Type": image.mime,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

writingRoutes.post("/:id/images", zValidator("json", noteImageUploadSchema), async (c) => {
  const result = await saveNoteImage(c.env, c.var.userId, c.req.param("id"), c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return c.json({ id: result.id }, 201);
});

const INVITE_DAYS = 7;
const nowIso = () => new Date().toISOString();
const newToken = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, ""); // ~64 hex

export interface NotePageRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  kind: string;
  title: string;
  body: string;
  position: number;
  updated_at: string;
  category_id: string | null; // 0017: vínculo com uma Área (life-area). NULL = pasta solta.
  source_id: string | null; // 0020: vínculo com uma FONTE (a porta de criar mora lá agora).
  // 0019 (cifra em repouso): colunas PARALELAS. Durante a migração o claro e o cifrado coexistem;
  // `enc=1` só depois do commit, e é o flag que manda no leitor (nunca adivinhar pelo conteúdo).
  title_enc: string | null;
  body_enc: string | null;
  enc: number;
  // 0042: QUEM criou a linha. NULL nas linhas antigas = o dono (era a única possibilidade).
  // Só difere de user_id quando um convidado cria dentro de um galho compartilhado.
  created_by: string | null;
  // 0021: qual REGIME cifrou esta linha — 'e2e' (o cliente, com a própria chave; o Worker nunca
  // decifra) ou 'server' (o Worker, com a DEK da conta — docs/ENCRYPTION.md). Só importa quando
  // enc=1; nas linhas em claro (enc=0) é o valor-padrão da coluna e não significa nada.
  enc_mode: "e2e" | "server";
}

/** O que vai no fio: o NotePage do contrato + o vínculo com a Área (0017) + os campos cifrados
 *  (0019). Fica LOCAL (não polui shared/types) — o cliente decifra e resolve a área. */
export type WireNotePage = NotePage & {
  category_id: string | null;
  source_id: string | null;
  title_enc: string | null;
  body_enc: string | null;
  enc: boolean;
};

/** Guarda do parent: precisa existir e ser do MESMO usuário. Sem a segunda metade dava pra
 * pendurar nó em conta ALHEIA — o GET filtra por user_id, então o nó "sumiria" pro dono e viraria
 * lixo inalcançável.
 *
 * O `AND kind = 'folder'` que existia aqui CAIU (2026-08-15). Ele guardava o modelo antigo
 * pasta→página; desde que a tela passou a criar tudo como `page` (nada nasce `folder`), ele
 * recusava com 422 exatamente a operação normal do Caderno — o "+" de uma linha da árvore. Página
 * dentro de página é o modelo agora, e o anti-ciclo do PATCH (wouldCycle) segue sendo o que
 * protege a árvore. */
export async function isValidParent(db: D1Database, parentId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM note_pages WHERE id = ?1 AND user_id = ?2")
    .bind(parentId, userId)
    .first();
  return row !== null;
}

/** Vincular uma pasta a uma Área (0017) só vale se a categoria for do PRÓPRIO usuário (§9) — senão
 *  a pasta apontaria pra uma área de outra conta (vínculo fantasma, inalcançável). */
async function isValidCategory(db: D1Database, categoryId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(categoryId, userId)
    .first();
  return row !== null;
}

/** 0020: mesma guarda pro vínculo com a FONTE — só a fonte do próprio usuário (§9). */
async function isValidSource(db: D1Database, sourceId: string, userId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM sources WHERE id = ?1 AND user_id = ?2").bind(sourceId, userId).first();
  return row !== null;
}

/** Mover para si mesmo ou para um descendente criaria ciclo — a subárvore inteira se
 * desconecta da raiz e some do GET (o cliente aninha por parent_id a partir de NULL).
 * Subimos os ANCESTRAIS do novo parent (WITH RECURSIVE, que o D1/SQLite suporta): se o nó
 * movido aparece no caminho até a raiz, é ciclo.
 * UNION (não UNION ALL): deduplica e por isso TERMINA mesmo se o dado já contiver um ciclo
 * pré-guard (o PATCH antigo aceitava parent_id sem checagem) — senão a CTE gira até o D1
 * matar a query e um mover legítimo vira 500. O passo recursivo também filtra user_id
 * (CONTRACTS §9): correntes envenenadas com parent de outro usuário param na fronteira. */
export async function wouldCycle(
  db: D1Database,
  nodeId: string,
  newParentId: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `WITH RECURSIVE ancestors(id, parent_id) AS (
       SELECT id, parent_id FROM note_pages WHERE id = ?1 AND user_id = ?3
       UNION
       SELECT np.id, np.parent_id FROM note_pages np
       JOIN ancestors a ON np.id = a.parent_id
       WHERE np.user_id = ?3
     )
     SELECT 1 FROM ancestors WHERE id = ?2 LIMIT 1`,
    )
    .bind(newParentId, nodeId, userId)
    .first();
  return row !== null;
}

/** Monta o objeto do FIO a partir da linha crua. No regime 'server' (0021) a cifra é um detalhe
 *  interno do Worker: decifra aqui com a DEK do DONO da linha (r.user_id — NUNCA de quem está
 *  pedindo, essencial no galho compartilhado) e devolve title/body em claro, com enc=false e
 *  title_enc/body_enc nulos — o cliente não sabe (nem precisa saber) que passou por cifra. Expor
 *  o ciphertext do servidor como se fosse e2e confundiria um futuro cliente e2e, que tentaria
 *  decifrá-lo com a PRÓPRIA chave e falharia (chaves de regimes diferentes nunca se misturam).
 *  No regime 'e2e' o comportamento é o de sempre: passa os blobs adiante sem tocar.
 */
export async function toNotePage(
  env: Env,
  db: D1Database,
  r: NotePageRow,
  shared?: { role: "member"; root: boolean; mine: boolean } | { role: "owner" },
): Promise<WireNotePage> {
  let title = r.title;
  let body = r.body;
  let titleEnc = r.title_enc ?? null;
  let bodyEnc = r.body_enc ?? null;
  let enc = r.enc === 1;

  if (enc && r.enc_mode === "server") {
    const dek = await getOrCreateDek(db, env, r.user_id);
    if (dek) {
      // cada campo decifra independente (payload/AAD por campo) — um pode faltar (nunca setado)
      title = titleEnc ? await decryptField(titleEnc, dek, "note_pages", r.id, "title") : title;
      body = bodyEnc ? await decryptField(bodyEnc, dek, "note_pages", r.id, "body") : body;
      titleEnc = null;
      bodyEnc = null;
      enc = false; // transparente pro cliente: do ponto de vista dele, isto é uma página em claro
    }
    // dek === null (CONTENT_KEK removido depois de ter cifrado linhas — configuração incomum):
    // não dá pra decifrar; devolve os campos como estão (title/body ficam vazios, title_enc/
    // body_enc com o ciphertext) em vez de derrubar a request com 500.
  }

  // Galho de OUTRA conta (sou convidado) — diferente de "minha página, com convidados" (role
  // 'owner'), onde os vínculos abaixo continuam sendo meus e valem.
  const alheio = shared?.role === "member";

  return {
    id: r.id,
    user_id: r.user_id,
    parent_id: r.parent_id,
    kind: r.kind === "folder" ? "folder" : "page",
    title,
    body,
    position: r.position,
    updated_at: r.updated_at,
    // 0017: o vínculo com a Área só faz sentido pro DONO (a categoria é dele). Num galho de OUTRA
    // conta o category_id apontaria pra uma área que não é minha → não exponho (resolve pra nada).
    category_id: alheio ? null : (r.category_id ?? null),
    // 0020: mesmo pacto do category_id — num galho de OUTRA conta a fonte não é minha, não exponho.
    source_id: alheio ? null : (r.source_id ?? null),
    title_enc: titleEnc,
    body_enc: bodyEnc,
    enc,
    ...(shared
      ? shared.role === "member"
        ? {
            shared_role: "member" as const,
            ...(shared.root ? { shared_root: true } : {}),
            // 0042: página que EU criei dentro do galho — é o que me autoriza a apagá-la.
            ...(shared.mine ? { shared_mine: true } : {}),
          }
        : { shared_role: "owner" as const }
      : {}),
  };
}

// GET / — a árvore do usuário + os GALHOS compartilhados comigo (flat; o cliente aninha por
// parent_id). Um galho compartilhado é o nó que outra conta dividiu comigo + TODA a subárvore
// dele (subtree recursivo); marco a RAIZ do galho (shared_root) pra o cliente listá-la em
// "Compartilhado comigo" — os descendentes vêm junto, sem a flag, e aninham normalmente sob ela.
writingRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const mine = await c.env.DB.prepare("SELECT * FROM note_pages WHERE user_id = ?1 ORDER BY position, created_at")
    .bind(userId)
    .all<NotePageRow>();

  // ids que EU sou membro direto (as raízes dos galhos que enxergo)
  const memberRows = await c.env.DB.prepare("SELECT note_page_id FROM note_page_members WHERE user_id = ?1")
    .bind(userId)
    .all<{ note_page_id: string }>();
  const rootIds = new Set(memberRows.results.map((r) => r.note_page_id));

  let sharedPages: WireNotePage[] = [];
  if (rootIds.size > 0) {
    // subárvore: as raízes de membership + tudo abaixo (desce por parent_id). UNION dedup.
    const sub = await c.env.DB.prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT note_page_id FROM note_page_members WHERE user_id = ?1
         UNION
         SELECT np.id FROM note_pages np JOIN subtree s ON np.parent_id = s.id
       )
       SELECT np.* FROM note_pages np JOIN subtree s ON np.id = s.id
       ORDER BY np.position, np.created_at`,
    )
      .bind(userId)
      .all<NotePageRow>();
    const inSet = new Set(sub.results.map((r) => r.id));
    sharedPages = await Promise.all(
      sub.results.map((r) =>
        // raiz do galho = nó de membership cujo pai NÃO está no galho (o pai é do dono, invisível
        // pra mim) — é o que ancora a seção "Compartilhado". Sub-pastas compartilhadas à parte
        // também são raízes se o pai não veio no meu galho. toNotePage decifra com a DEK do
        // DONO (r.user_id) — nunca a de quem está pedindo (essencial: eu não tenho DEK alheia).
        toNotePage(c.env, c.env.DB, r, {
          role: "member",
          root: rootIds.has(r.id) && !(r.parent_id && inSet.has(r.parent_id)),
          mine: r.created_by === userId, // 0042: escrita minha dentro do caderno do outro
        }),
      ),
    );
  }

  // As MINHAS páginas que têm convidados (a raiz de cada galho que eu dividi). Elas ganham
  // shared_role='owner' — o significado que o campo sempre teve no contrato e que ninguém
  // preenchia — pra a coluna poder juntá-las na seção "Compartilhado", como faz o Notion. Sem
  // isto, o que eu divido fica misturado na minha árvore sem sinal nenhum: não há nenhum lugar
  // no app que responda "o que é nosso?".
  const meusCompartilhados = await c.env.DB.prepare(
    `SELECT DISTINCT m.note_page_id AS id FROM note_page_members m
     JOIN note_pages p ON p.id = m.note_page_id WHERE p.user_id = ?1`,
  )
    .bind(userId)
    .all<{ id: string }>();
  const comConvidados = new Set(meusCompartilhados.results.map((r) => r.id));

  const minePages = await Promise.all(
    mine.results.map((r) => toNotePage(c.env, c.env.DB, r, comConvidados.has(r.id) ? { role: "owner" } : undefined)),
  );
  return c.json({ pages: [...minePages, ...sharedPages] });
});

// POST / — cria pasta ou página
writingRoutes.post("/", zValidator("json", createNotePageSchema), async (c) => {
  const userId = c.var.userId;
  const { kind, title, parent_id, body } = c.req.valid("json");

  // 0017: o vínculo com a Área (category_id) NÃO está no schema estreito — chega no corpo cru
  // (o zValidator descarta chaves que não conhece). Lê o corpo já parseado (Hono cacheia o json)
  // e aceita só string; qualquer outra coisa = sem vínculo.
  const raw = (await c.req.json().catch(() => ({}))) as { category_id?: unknown; source_id?: unknown };
  const categoryId = typeof raw.category_id === "string" ? raw.category_id : null;
  // 0020: o vínculo com a FONTE viaja pelo mesmo caminho (corpo cru, guarda de posse abaixo).
  const sourceId = typeof raw.source_id === "string" ? raw.source_id : null;

  // EM QUE ESPAÇO a página nasce. Quase sempre no meu; mas dentro de um galho que alguém dividiu
  // comigo, ela nasce no espaço do DONO — senão ficaria pendurada numa árvore que não é a dele e
  // sumiria para os dois (o GET do galho monta a subárvore a partir do user_id do dono).
  //
  // Até 2026-08-15 isto era `isValidParent(parent_id, userId)`, que exige o pai ser MEU: o
  // convidado podia reescrever o corpo de uma página do galho, mas não acrescentar uma página nova
  // ali dentro — e recebia 422 `invalid_parent`, o mesmo código de dado malformado. Num caderno
  // que um casal divide, isso não se sustentava. `noteAccess` já sabe responder "sou dono, sou
  // membro, ou não sou nada" — e continua fechando a porta para quem não tem acesso nenhum.
  let ownerId = userId;
  if (parent_id != null) {
    const acesso = await noteAccess(c.env.DB, parent_id, userId);
    if (!acesso) return c.json({ error: "invalid_parent" }, 422);
    ownerId = acesso.ownerId;
  }
  const noGalhoDeOutro = ownerId !== userId;

  // Vínculo com Área/Fonte é coisa do MEU espaço: pendurar a área do convidado numa página que
  // vai morar na conta do dono criaria um vínculo fantasma (o dono não tem essa área). Dentro de
  // galho alheio, a página nasce sem vínculo.
  const linkCategoria = noGalhoDeOutro ? null : categoryId;
  const linkFonte = noGalhoDeOutro ? null : sourceId;
  if (linkCategoria != null && !(await isValidCategory(c.env.DB, linkCategoria, userId))) {
    return c.json({ error: "invalid_category" }, 422);
  }
  if (linkFonte != null && !(await isValidSource(c.env.DB, linkFonte, userId))) {
    return c.json({ error: "invalid_source" }, 422);
  }

  // O teto é do DONO do espaço: é o caderno dele que cresce.
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1")
    .bind(ownerId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.notePages) return c.json({ error: "limit_reached", limit: "notePages" }, 422);

  const next = await c.env.DB.prepare(
    "SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM note_pages WHERE user_id = ?1 AND parent_id IS ?2",
  )
    .bind(ownerId, parent_id ?? null)
    .first<{ pos: number }>();

  const id = crypto.randomUUID();

  // 0021 · cifra obrigatória e sem cerimônia: se a cifra está ligada, toda página NOVA já nasce
  // cifrada (regime 'server') — nunca guarda um instante de texto claro no banco. Sem CONTENT_KEK
  // (dev local), dek é null e o caminho é o de sempre (claro, enc=0).
  // A DEK é a do DONO da linha — é com ela que `toNotePage` vai decifrar depois (ele lê
  // `r.user_id`, nunca quem pediu). Cifrar com a chave do convidado deixaria a página ilegível
  // para os dois.
  const dek = await getOrCreateDek(c.env.DB, c.env, ownerId);
  const plainTitle = title ?? "";
  const plainBody = body ?? "";
  let storeTitle = plainTitle;
  let storeBody = plainBody;
  let titleEnc: string | null = null;
  let bodyEnc: string | null = null;
  if (dek) {
    titleEnc = await encryptField(plainTitle, dek, "note_pages", id, "title");
    bodyEnc = await encryptField(plainBody, dek, "note_pages", id, "body");
    storeTitle = "";
    storeBody = "";
  }

  // 0042 · created_by = QUEM escreveu, sempre (mesmo quando sou o dono — assim a coluna não fica
  // pela metade e o leitor nunca precisa adivinhar). `user_id` continua respondendo de quem é o
  // ESPAÇO; são perguntas diferentes desde que o convidado passou a poder criar aqui dentro.
  const insertPage = c.env.DB.prepare(
    `INSERT INTO note_pages
       (id, user_id, parent_id, kind, title, body, position, category_id, source_id, title_enc, body_enc, enc, enc_mode, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
  ).bind(
    id,
    ownerId,
    parent_id ?? null,
    kind,
    storeTitle,
    storeBody,
    next?.pos ?? 0,
    linkCategoria,
    linkFonte,
    titleEnc,
    bodyEnc,
    dek ? 1 : 0,
    dek ? "server" : "e2e",
    userId,
  );
  await insertPage.run();
  if (writesBody({ body })) await creditWritingDay(c.env.DB, userId);

  const row = await c.env.DB.prepare("SELECT * FROM note_pages WHERE id = ?1").bind(id).first<NotePageRow>();
  const page = await toNotePage(c.env, c.env.DB, row!);
  // Quem criou dentro de galho alheio recebe a página já marcada como do galho: sem isso o
  // cliente a guardaria no cache como "minha" até o próximo GET e a desenharia fora do lugar.
  // `shared_mine` vai junto porque é o que autoriza o ⋯ com "Apagar" na linha recém-nascida —
  // sem ele, a página só ganharia lixeira depois do próximo GET.
  return c.json({ page: noGalhoDeOutro ? { ...page, shared_role: "member" as const, shared_mine: true } : page }, 201);
});

// POST /enc/commit — o ÚNICO lugar onde o texto claro sai do banco (0019). Só chega aqui depois
// de o cliente ter exportado tudo em claro e conferido o round-trip de cada linha (§3 do plano).
// Esvazia claro e liga `enc` apenas nas linhas que JÁ têm ciphertext; galho compartilhado fica
// de fora (cifra + compartilhamento é fase 2), então o dono nunca perde acesso ao que dividiu.
//
// CAS por hash do texto claro (CHECKLIST_CIFRA, falha #10 — bug real que existia sem isso):
// o cliente manda, por página, o hash do claro que ELE cifrou. Antes de apagar, recalculamos o
// hash do que está gravado NESTE instante e só limpamos se bater — senão outro dispositivo pode
// ter salvo uma versão nova em claro (enc ainda é 0, o PATCH comum aceita) DEPOIS que esta aba
// cifrou uma versão velha, e o commit sem checagem apagaria a versão nova pra sempre. Linha que
// não bate NÃO é limpa (fica claro+cifrado — estado íntegro, o leitor usa o claro) e volta em
// `skipped_changed`; quem chama não declara a migração completa enquanto essa lista não for vazia.
// Não usamos `updated_at` como CAS: o `datetime('now')` do SQLite tem granularidade de SEGUNDO, e
// dois saves no mesmo segundo passariam batido — o hash do conteúdo é exato.
writingRoutes.post("/enc/commit", zValidator("json", encCommitSchema), async (c) => {
  const userId = c.var.userId;
  const { pages: requested } = c.req.valid("json");

  // nós compartilhados: a raiz com membros e toda a subárvore dela
  const shared = await c.env.DB.prepare(
    `WITH RECURSIVE sh(id) AS (
       SELECT m.note_page_id FROM note_page_members m
       JOIN note_pages p ON p.id = m.note_page_id
       WHERE p.user_id = ?1
       UNION
       SELECT np.id FROM note_pages np JOIN sh ON np.parent_id = sh.id WHERE np.user_id = ?1
     )
     SELECT id FROM sh`,
  )
    .bind(userId)
    .all<{ id: string }>();
  const skip = new Set((shared.results ?? []).map((r) => r.id));

  const toCommit: string[] = [];
  const skippedChanged: string[] = [];
  for (const { id, plain_sha256 } of requested) {
    if (skip.has(id)) continue; // galho compartilhado: nem tenta (não é "mudou", é fora do escopo)
    const row = await c.env.DB.prepare(
      "SELECT title, body FROM note_pages WHERE id = ?1 AND user_id = ?2 AND title_enc IS NOT NULL",
    )
      .bind(id, userId)
      .first<{ title: string; body: string }>();
    if (!row) continue; // não existe (mais) pra este usuário, ou ainda sem ciphertext — nada a comitar
    const hashAgora = await plainPairHash(row.title, row.body);
    if (hashAgora === plain_sha256) {
      toCommit.push(id);
    } else {
      skippedChanged.push(id); // claro mudou depois que o cliente cifrou — preserva a versão nova
    }
  }

  if (toCommit.length > 0) {
    await c.env.DB.batch(
      toCommit.map((id) =>
        c.env.DB.prepare(
          // enc_mode = 'e2e' explícito (0021): esta rota é o caminho E2E — o cliente cifrou com a
          // PRÓPRIA chave, o Worker nunca deve tentar decifrar isto (toNotePage só decifra
          // enc_mode='server'). O default da coluna já cobre isto, mas explícito não confia em
          // default silencioso pra uma decisão de segurança.
          "UPDATE note_pages SET title = '', body = '', enc = 1, enc_mode = 'e2e' WHERE id = ?1 AND user_id = ?2 AND title_enc IS NOT NULL",
        ).bind(id, userId),
      ),
    );
  }
  return c.json({ ok: true, committed: toCommit.length, skipped_shared: skip.size, skipped_changed: skippedChanged });
});

// POST /enc/backfill — converte em lote as páginas AINDA em claro (enc=0) pro regime 'server'
// (docs/ENCRYPTION.md, Fatia 2). Diferente do /enc/commit acima (regime e2e: o CLIENTE cifra e
// só pede pro Worker apagar o claro), aqui é o WORKER quem lê o claro, cifra e grava — não precisa
// de CAS por hash porque ele é o ÚNICO escritor de conteúdo (toda escrita nova já passa por
// POST/PATCH acima, que já cifram na hora); uma linha tocada por outra requisição ENTRE o SELECT
// e o UPDATE já está com enc=1 nesse instante, e a guarda `WHERE enc = 0` do UPDATE simplesmente
// não acha a linha — sem corrida, sem perda. Retomável: processa um LOTE por chamada (contas
// grandes precisam de várias chamadas; quem chama repete até `remaining` chegar a 0).
const BACKFILL_BATCH = 50;
writingRoutes.post("/enc/backfill", async (c) => {
  const userId = c.var.userId;

  const dek = await getOrCreateDek(c.env.DB, c.env, userId);
  if (!dek) return c.json({ error: "encryption_disabled" }, 422); // sem CONTENT_KEK — nada a fazer

  const batch = await c.env.DB.prepare("SELECT id, title, body FROM note_pages WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
    .bind(userId, BACKFILL_BATCH)
    .all<{ id: string; title: string; body: string }>();

  let converted = 0;
  for (const row of batch.results) {
    const titleEnc = await encryptField(row.title, dek, "note_pages", row.id, "title");
    const bodyEnc = await encryptField(row.body, dek, "note_pages", row.id, "body");
    // guarda WHERE enc = 0: se esta linha foi cifrada por OUTRA requisição nesse meio-tempo
    // (ex.: um PATCH de autosave concorrente), o UPDATE não acha ninguém e não sobrescreve nada.
    const res = await c.env.DB.prepare(
      `UPDATE note_pages SET title = '', body = '', title_enc = ?1, body_enc = ?2, enc = 1, enc_mode = 'server'
       WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
    )
      .bind(titleEnc, bodyEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) converted++;
  }

  const remaining = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1 AND enc = 0")
    .bind(userId)
    .first<{ n: number }>();
  return c.json({ converted, remaining: remaining?.n ?? 0 });
});

// PATCH /:id — atualiza (autosave manda body; renomear manda title; mover manda parent_id)
writingRoutes.patch("/:id", zValidator("json", updateNotePageSchema), async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const body = c.req.valid("json");

  // Acesso pelo NÓ (dono OU membro de galho compartilhado) — nunca `user_id = ?` inline (§9):
  // pra um galho de outra conta, a linha é do DONO, e checar por mim daria not_found falso.
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  // O convidado edita só CONTEÚDO (título/corpo); a ESTRUTURA do dono (mover/reordenar) é dele.
  if (access.role === "member" && (body.parent_id !== undefined || body.position !== undefined)) {
    return c.json({ error: "forbidden" }, 403);
  }
  const ownerId = access.ownerId; // as guardas de árvore e o UPDATE são no espaço do DONO

  // Mover (parent_id não-nulo): mesmo guarda do POST + anti-ciclo. parent_id null = raiz, sempre ok.
  // (Só o dono chega aqui — o membro já foi barrado acima; ownerId === userId neste ramo.)
  if (body.parent_id != null) {
    if (!(await isValidParent(c.env.DB, body.parent_id, ownerId))) {
      return c.json({ error: "invalid_parent" }, 422);
    }
    if (id === body.parent_id || (await wouldCycle(c.env.DB, id, body.parent_id, ownerId))) {
      return c.json({ error: "circular_move" }, 422);
    }
  }

  // 0021 · regime 'server': o PATCH comum (autosave manda title/body em CLARO, sem saber que
  // existe cifra) fica transparente — se a cifra está ligada, cifra aqui e nunca deixa o claro
  // tocar o disco. Fica de FORA quando o payload já traz title_enc/body_enc explícito: isso é o
  // caminho E2E antigo (guardado pra fase futura, docs/ENCRYPTION.md) e não se mistura com este.
  const plainContentTouched =
    (body.title !== undefined || body.body !== undefined) &&
    body.title_enc === undefined &&
    body.body_enc === undefined;
  let serverEncTitle: string | null = null;
  let serverEncBody: string | null = null;
  let serverEncApplies = false;

  if (plainContentTouched) {
    // a DEK é do DONO da linha (ownerId), nunca a de quem pede — um convidado editando um galho
    // compartilhado cifra com a chave do dono, senão o próprio dono não conseguiria abrir depois.
    const dek = await getOrCreateDek(c.env.DB, c.env, ownerId);
    if (dek) {
      const current = await c.env.DB.prepare("SELECT title, body, enc, enc_mode FROM note_pages WHERE id = ?1")
        .bind(id)
        .first<{ title: string; body: string; enc: number; enc_mode: "e2e" | "server" }>();
      // enc_mode='e2e' com enc=1 é o caminho antigo intocado (linha já migrada por /enc/commit) —
      // nunca sobrescreve com cifra do servidor. Fora isso (enc=0, ou já enc=1/'server' de um
      // PATCH anterior) segue o regime novo.
      if (current) {
        const isE2eRow = current.enc === 1 && current.enc_mode === "e2e";
        if (!isE2eRow) {
          serverEncApplies = true;
          // campo tocado por este PATCH: cifra o valor NOVO. Campo NÃO tocado: se ainda está em
          // claro na coluna (nunca foi cifrado), cifra o que já está lá — nunca deixar a linha
          // "meio cifrada", onde `enc=1` mentiria sobre metade do conteúdo continuar em claro.
          if (body.title !== undefined) serverEncTitle = await encryptField(body.title, dek, "note_pages", id, "title");
          else if (current.enc !== 1)
            serverEncTitle = await encryptField(current.title, dek, "note_pages", id, "title");
          if (body.body !== undefined) serverEncBody = await encryptField(body.body, dek, "note_pages", id, "body");
          else if (current.enc !== 1) serverEncBody = await encryptField(current.body, dek, "note_pages", id, "body");
        }
      }
    }
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;
  if (serverEncApplies) {
    if (serverEncTitle !== null) {
      sets.push("title = ''", `title_enc = ?${n}`);
      vals.push(serverEncTitle);
      n++;
    }
    if (serverEncBody !== null) {
      sets.push("body = ''", `body_enc = ?${n}`);
      vals.push(serverEncBody);
      n++;
    }
    sets.push("enc = 1", "enc_mode = 'server'");
  } else {
    if (body.title !== undefined) {
      sets.push(`title = ?${n}`);
      vals.push(body.title);
      n++;
    }
    if (body.body !== undefined) {
      sets.push(`body = ?${n}`);
      vals.push(body.body);
      n++;
    }
  }
  // 0019: cifrado entra AO LADO do claro (o claro só some no commit da migração, §3 do plano) —
  // caminho E2E, intocado. Membro de galho compartilhado não cifra: chave por membro é fase
  // futura, e cifrar aqui trancaria o galho pro próprio dono.
  if (body.title_enc !== undefined || body.body_enc !== undefined) {
    if (access.role === "member") return c.json({ error: "forbidden" }, 403);
    if (body.title_enc !== undefined) {
      sets.push(`title_enc = ?${n}`);
      vals.push(body.title_enc);
      n++;
    }
    if (body.body_enc !== undefined) {
      sets.push(`body_enc = ?${n}`);
      vals.push(body.body_enc);
      n++;
    }
  }
  if (body.parent_id !== undefined) {
    sets.push(`parent_id = ?${n}`);
    vals.push(body.parent_id);
    n++;
  }
  if (body.position !== undefined) {
    sets.push(`position = ?${n}`);
    vals.push(body.position);
    n++;
  }

  const updatePage = c.env.DB.prepare(
    `UPDATE note_pages SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`,
  ).bind(...vals, id, ownerId);
  await updatePage.run();
  // Quem escreveu ganha o dia de escrita, mesmo num galho de outra conta (migration 0114).
  if (writesBody(body)) await creditWritingDay(c.env.DB, userId);

  const row = await c.env.DB.prepare("SELECT * FROM note_pages WHERE id = ?1").bind(id).first<NotePageRow>();
  return c.json({ page: await toNotePage(c.env, c.env.DB, row!) });
});

// DELETE /:id — apaga nó (filhos caem por cascade self-referential, como em categories).
//
// O DONO apaga o que quiser no espaço dele. O CONVIDADO apaga só o que ELE MESMO criou
// (created_by, 0042) e só enquanto essa página estiver VAZIA de filhas — porque o DELETE
// cascateia, e uma página que ganhou conteúdo depois pode estar cheia de texto do dono; desfazer
// a própria criação não pode virar uma porta pra levar junto o que é do outro. Fora isso, o
// convidado não mexe na estrutura do dono: pra deixar o galho ele "sai" (DELETE /:id/members/:me),
// que só solta a membership.
writingRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");

  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  if (access.role !== "owner") {
    const row = await c.env.DB.prepare("SELECT created_by FROM note_pages WHERE id = ?1")
      .bind(id)
      .first<{ created_by: string | null }>();
    if (row?.created_by !== userId) return c.json({ error: "forbidden" }, 403);
    const kid = await c.env.DB.prepare("SELECT 1 FROM note_pages WHERE parent_id = ?1 LIMIT 1").bind(id).first();
    if (kid) return c.json({ error: "forbidden" }, 403);
  }

  // O escopo do DELETE é o DONO da linha (access.ownerId), não quem pediu: num galho
  // compartilhado a linha é do dono, e `user_id = userId` não acharia nada.
  await c.env.DB.prepare("DELETE FROM note_pages WHERE id = ?1 AND user_id = ?2").bind(id, access.ownerId).run();
  return c.json({ deleted: true });
});

// ── COMPARTILHAR o nó (página/pasta) — espelha worker/routes/share.ts, unidade = note_pages ──
// Convite por LINK (1 vivo por nó; recriar revoga o anterior). Só o dono convida/gere membros; o
// membro só se vê e pode SAIR. Toda decisão passa por noteAccess (§9). Aceite/prévia vivem em
// share.ts (/invites/:token) — o MESMO /invite:token das fontes resolve as duas tabelas.

/** POST /:id/invite — (re)cria o link do nó. Só o dono; qualquer nó (página OU pasta). */
writingRoutes.post("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const live = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM note_invites WHERE created_by = ?1 AND note_page_id != ?2 AND expires_at > ?3",
  )
    .bind(userId, id, nowIso())
    .first<{ n: number }>();
  if ((live?.n ?? 0) >= LIMITS.liveInvitesPerUser) {
    return c.json({ error: "limit_reached", limit: "invites" }, 422);
  }

  const token = newToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM note_invites WHERE note_page_id = ?1").bind(id),
    c.env.DB.prepare(
      "INSERT INTO note_invites (token, note_page_id, created_by, expires_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(token, id, userId, expires),
  ]);
  return c.json({ token, expires_at: expires }, 201);
});

/** GET /:id/invite — o link vivo (se houver), pro painel do dono. */
writingRoutes.get("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const row = await c.env.DB.prepare("SELECT token, expires_at FROM note_invites WHERE note_page_id = ?1")
    .bind(id)
    .first<{ token: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso()) return c.json({ link: null });
  return c.json({ link: { token: row.token, expires_at: row.expires_at } });
});

/** DELETE /:id/invite — revoga o link (membros que já entraram continuam). */
writingRoutes.delete("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM note_invites WHERE note_page_id = ?1").bind(id).run();
  return c.json({ deleted: true });
});

/** GET /:id/members — dono + convidados do nó. Nome de exibição, NUNCA e-mail. Visível a
 *  quem tem acesso (dono ou membro do galho). */
writingRoutes.get("/:id/members", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  const rows = await c.env.DB.prepare(
    `SELECT np.user_id AS user_id, u.display_name AS name, 'owner' AS role
       FROM note_pages np JOIN users u ON u.id = np.user_id WHERE np.id = ?1
       UNION ALL
       SELECT m.user_id, u.display_name, 'editor'
       FROM note_page_members m JOIN users u ON u.id = m.user_id
       WHERE m.note_page_id = ?1
       ORDER BY role DESC`,
  )
    .bind(id)
    .all<{ user_id: string; name: string | null; role: "owner" | "editor" }>();
  const members: NotePageMember[] = rows.results.map((r) => ({ ...r, me: r.user_id === userId }));
  return c.json({ members });
});

/** DELETE /:id/members/:userId — dono remove qualquer convidado; membro remove a si (sair). */
writingRoutes.delete("/:id/members/:userId", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const target = c.req.param("userId");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  if (access.role !== "owner" && target !== userId) return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM note_page_members WHERE note_page_id = ?1 AND user_id = ?2")
    .bind(id, target)
    .run();
  return c.json({ deleted: true });
});
