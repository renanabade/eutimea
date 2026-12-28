// worker/routes/share.ts — compartilhamento de fonte entre contas (fase 1, 2026-07-06).
//
// Convite por LINK: o dono gera um token (1 link vivo por fonte, validade 7 dias, multi-uso
// até o teto de membros); quem abre /invite/:token logado entra como 'editor'. O dono
// gerencia membros; o membro pode sair. Só SHAREABLE_TYPES compartilham (fase 1: 'list').
// Privacidade entre membros: expõe display_name, NUNCA e-mail.
// Escopo: TODA decisão de acesso passa por sourceAccess (worker/lib/access.ts, CONTRACTS §9).
//
// Montado em worker/index.ts com caminhos completos a partir de /api ("/sources/:id/invite",
// "/sources/:id/members", "/invites/:token/..."). Erros são CÓDIGOS — a UI traduz depois.

import { Hono } from "hono";
import type { AppBindings, Env } from "../env";
import { GLOBAL_SCENARIO_TYPES, SHAREABLE_TYPES, type SourceType } from "../../shared/types";
import { SINGLETON_TYPES } from "../../shared/templates";
import { LIMITS } from "../../shared/limits";
import { sourceAccess } from "../lib/access";
import { getOrCreateDek, decryptField } from "../lib/contentCrypto";
import { decryptTitle } from "../lib/sourceCrypto";
import { buildSourceCopy } from "../sources/copy";
import { prepareOwnershipTransfer } from "../sources/transfer";

export const shareRoutes = new Hono<AppBindings>();

const INVITE_DAYS = 7;
const nowIso = () => new Date().toISOString();
const newToken = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, ""); // ~64 hex, URL-safe

// --- LINK DE CONVITE (só o dono) -----------------------------------------------------

/** POST /sources/:id/invite — (re)cria o link. 1 link vivo por fonte: recriar REVOGA o
 *  anterior (o link antigo morre na hora). Só o dono; só tipo compartilhável. */
shareRoutes.post("/sources/:id/invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");

  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);
  // Assinatura por link não se compartilha nesta versão: o link é segredo de quem assinou (#75).
  if (access.subscribed) return c.json({ error: "not_shareable" }, 422);

  const src = await c.env.DB.prepare("SELECT type FROM sources WHERE id = ?1").bind(sourceId).first<{ type: string }>();
  if (!src || !(SHAREABLE_TYPES as string[]).includes(src.type)) {
    return c.json({ error: "not_shareable" }, 422);
  }

  // Anti-spam de link: teto de links vivos por usuário (recriar no MESMO source não conta,
  // porque troca 1 por 1). O teto morde quem tenta abrir link em fontes demais.
  const live = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM share_invites WHERE created_by = ?1 AND source_id != ?2 AND expires_at > ?3",
  )
    .bind(userId, sourceId, nowIso())
    .first<{ n: number }>();
  if ((live?.n ?? 0) >= LIMITS.liveInvitesPerUser) {
    return c.json({ error: "limit_reached", limit: "invites" }, 422);
  }

  const token = newToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM share_invites WHERE source_id = ?1").bind(sourceId),
    c.env.DB.prepare(
      "INSERT INTO share_invites (token, source_id, created_by, expires_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(token, sourceId, userId, expires),
  ]);
  return c.json({ token, expires_at: expires }, 201);
});

/** GET /sources/:id/invite — o link vivo (se houver), pro painel do dono. */
shareRoutes.get("/sources/:id/invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const row = await c.env.DB.prepare("SELECT token, expires_at FROM share_invites WHERE source_id = ?1")
    .bind(sourceId)
    .first<{ token: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso()) return c.json({ link: null });
  return c.json({ link: { token: row.token, expires_at: row.expires_at } });
});

/** DELETE /sources/:id/invite — revoga o link (membros que já entraram continuam). */
shareRoutes.delete("/sources/:id/invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM share_invites WHERE source_id = ?1").bind(sourceId).run();
  return c.json({ deleted: true });
});

// --- LINK PARA ENVIAR UMA CÓPIA ------------------------------------------------------

/** Cria um link de uso único. Dono ou membro pode enviar o conteúdo que já enxerga. */
shareRoutes.post("/sources/:id/copy-invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  const live = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM copy_invites WHERE created_by = ?1 AND source_id != ?2 AND expires_at > ?3",
  )
    .bind(userId, sourceId, nowIso())
    .first<{ n: number }>();
  if ((live?.n ?? 0) >= LIMITS.liveInvitesPerUser) {
    return c.json({ error: "limit_reached", limit: "invites" }, 422);
  }

  const token = newToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM copy_invites WHERE source_id = ?1 AND created_by = ?2").bind(sourceId, userId),
    c.env.DB.prepare(
      "INSERT INTO copy_invites (token, source_id, created_by, expires_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(token, sourceId, userId, expires),
  ]);
  return c.json({ token, expires_at: expires }, 201);
});

shareRoutes.get("/sources/:id/copy-invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  const row = await c.env.DB.prepare(
    `SELECT ci.token, ci.expires_at
     FROM copy_invites ci
     LEFT JOIN copy_invite_acceptances ca ON ca.token = ci.token
     WHERE ci.source_id = ?1 AND ci.created_by = ?2 AND ca.token IS NULL`,
  )
    .bind(sourceId, userId)
    .first<{ token: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso()) return c.json({ link: null });
  return c.json({ link: row });
});

shareRoutes.delete("/sources/:id/copy-invite", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("DELETE FROM copy_invites WHERE source_id = ?1 AND created_by = ?2")
    .bind(sourceId, userId)
    .run();
  return c.json({ deleted: true });
});

// --- MEMBROS (dono + convidados) -----------------------------------------------------

/** GET /sources/:id/members — dono + convidados. Nome de exibição, NUNCA e-mail.
 *  Visível a qualquer um com acesso à fonte (dono ou membro). */
shareRoutes.get("/sources/:id/members", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  const rows = await c.env.DB.prepare(
    `SELECT s.user_id AS user_id, u.display_name AS name, 'owner' AS role
       FROM sources s JOIN users u ON u.id = s.user_id WHERE s.id = ?1
       UNION ALL
       SELECT m.user_id, u.display_name, 'editor'
       FROM source_members m JOIN users u ON u.id = m.user_id
       WHERE m.source_id = ?1
       ORDER BY role DESC`,
  )
    .bind(sourceId)
    .all<{ user_id: string; name: string | null; role: "owner" | "editor" }>();

  const members = rows.results.map((r) => ({ ...r, me: r.user_id === userId }));
  return c.json({ members });
});

/** DELETE /sources/:id/members/:userId — dono remove qualquer um; membro remove a si (sair).
 *  Efeito imediato: a próxima query do removido devolve not_found (CONTRACTS §9). */
shareRoutes.delete("/sources/:id/members/:userId", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const target = c.req.param("userId");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  // membro só pode remover a si mesmo; dono remove qualquer membro. (Ninguém "remove" o dono.)
  if (access.role !== "owner" && target !== userId) return c.json({ error: "not_found" }, 404);

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM source_item_assignees WHERE source_id = ?1 AND user_id = ?2").bind(sourceId, target),
    c.env.DB.prepare("DELETE FROM agenda_event_assignees WHERE source_id = ?1 AND user_id = ?2").bind(sourceId, target),
    c.env.DB.prepare("DELETE FROM source_members WHERE source_id = ?1 AND user_id = ?2").bind(sourceId, target),
    // Quem entrou pelo link com um convite de amigo ainda aberto não pode voltar por ele.
    c.env.DB.prepare("DELETE FROM share_requests WHERE source_id = ?1 AND to_user = ?2").bind(sourceId, target),
  ]);
  return c.json({ deleted: true });
});

// --- TRANSFERÊNCIA DE PROPRIEDADE ----------------------------------------------------

shareRoutes.get("/sources/:id/transfer", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  const row = await c.env.DB.prepare(
    `SELECT tr.from_user_id, tr.to_user_id, tr.expires_at,
            uf.display_name AS from_name, ut.display_name AS to_name
     FROM source_transfer_requests tr
     JOIN users uf ON uf.id = tr.from_user_id
     JOIN users ut ON ut.id = tr.to_user_id
     WHERE tr.source_id = ?1`,
  )
    .bind(sourceId)
    .first<{
      from_user_id: string;
      to_user_id: string;
      expires_at: string;
      from_name: string | null;
      to_name: string | null;
    }>();
  if (!row || row.expires_at <= nowIso()) return c.json({ transfer: null });
  return c.json({ transfer: { ...row, me_target: row.to_user_id === userId } });
});

shareRoutes.post("/sources/:id/transfer", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);
  const body = await c.req.json<{ to_user_id?: unknown }>().catch((): { to_user_id?: unknown } => ({}));
  if (typeof body.to_user_id !== "string" || body.to_user_id === userId) {
    return c.json({ error: "invalid_body" }, 422);
  }
  const source = await c.env.DB.prepare("SELECT type FROM sources WHERE id = ?1 AND user_id = ?2")
    .bind(sourceId, userId)
    .first<{ type: string }>();
  if (!source || !(SHAREABLE_TYPES as string[]).includes(source.type)) {
    return c.json({ error: "not_shareable" }, 422);
  }
  const member = await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 AND user_id = ?2")
    .bind(sourceId, body.to_user_id)
    .first();
  if (!member) return c.json({ error: "member_required" }, 422);

  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await c.env.DB.prepare(
    `INSERT INTO source_transfer_requests (source_id, from_user_id, to_user_id, expires_at)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(source_id) DO UPDATE SET from_user_id = ?2, to_user_id = ?3,
       expires_at = ?4, created_at = datetime('now')`,
  )
    .bind(sourceId, userId, body.to_user_id, expires)
    .run();
  return c.json({ transfer: { from_user_id: userId, to_user_id: body.to_user_id, expires_at: expires } }, 201);
});

shareRoutes.delete("/sources/:id/transfer", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  const request = await c.env.DB.prepare(
    "SELECT from_user_id, to_user_id FROM source_transfer_requests WHERE source_id = ?1",
  )
    .bind(sourceId)
    .first<{ from_user_id: string; to_user_id: string }>();
  if (!request || (request.from_user_id !== userId && request.to_user_id !== userId)) {
    return c.json({ error: "not_found" }, 404);
  }
  await c.env.DB.prepare("DELETE FROM source_transfer_requests WHERE source_id = ?1").bind(sourceId).run();
  return c.json({ deleted: true });
});

shareRoutes.post("/sources/:id/transfer/accept", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const request = await c.env.DB.prepare(
    `SELECT tr.from_user_id, tr.to_user_id, tr.expires_at, s.type
     FROM source_transfer_requests tr JOIN sources s ON s.id = tr.source_id
     WHERE tr.source_id = ?1`,
  )
    .bind(sourceId)
    .first<{
      from_user_id: string;
      to_user_id: string;
      expires_at: string;
      type: string;
    }>();
  if (!request || request.to_user_id !== userId || request.expires_at <= nowIso()) {
    return c.json({ error: "not_found" }, 404);
  }
  const stillMember = await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 AND user_id = ?2")
    .bind(sourceId, userId)
    .first();
  if (!stillMember) return c.json({ error: "not_found" }, 404);

  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.sources) return c.json({ error: "limit_reached", limit: "sources" }, 422);
  const target = await c.env.DB.prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ active_scenario_id: string | null }>();
  const scenarioId = GLOBAL_SCENARIO_TYPES.includes(request.type as SourceType)
    ? null
    : (target?.active_scenario_id ?? null);
  if (SINGLETON_TYPES.includes(request.type as SourceType)) {
    const conflict = await c.env.DB.prepare(
      "SELECT id FROM sources WHERE user_id = ?1 AND type = ?2 AND scenario_id IS ?3 AND id != ?4 LIMIT 1",
    )
      .bind(userId, request.type, scenarioId, sourceId)
      .first<{ id: string }>();
    if (conflict) return c.json({ error: "singleton_exists", source_id: conflict.id }, 409);
  }

  const statements = await prepareOwnershipTransfer(
    c.env.DB,
    c.env,
    sourceId,
    request.from_user_id,
    userId,
    scenarioId,
  );
  if (!statements) return c.json({ error: "not_found" }, 404);
  if (statements.length > 32) return c.json({ error: "transfer_too_large" }, 422);
  statements.push(
    c.env.DB.prepare("DELETE FROM share_invites WHERE source_id = ?1").bind(sourceId),
    c.env.DB.prepare("DELETE FROM share_requests WHERE source_id = ?1").bind(sourceId),
    c.env.DB.prepare("DELETE FROM source_transfer_requests WHERE source_id = ?1").bind(sourceId),
    c.env.DB.prepare(
      `INSERT INTO source_ownership_history (id, source_id, from_user_id, to_user_id)
       VALUES (?1, ?2, ?3, ?4)`,
    ).bind(crypto.randomUUID(), sourceId, request.from_user_id, userId),
  );
  await c.env.DB.batch(statements);
  return c.json({ source_id: sourceId, transferred: true });
});

// --- CONVITE (o lado do convidado) ---------------------------------------------------

/** GET /invite-preview/:token — prévia PÚBLICA (SEM sessão) do convite: valida o token e
 *  devolve o nome da lista + quem convidou. Serve a tela deslogada de /invite/:token, que
 *  antes virava funil de cadastro sem validar o token (achado #24: link forjado/morto colhia
 *  signups). Rate-limited no index.ts (30/min). NUNCA expõe e-mail; token inválido/expirado
 *  → 404 invite_invalid, sem revelar nada. Fica FORA do requireAuth (path != /invites/*). */
shareRoutes.get("/invite-preview/:token", async (c) => {
  const token = c.req.param("token");
  const row = await c.env.DB.prepare(
    `SELECT i.expires_at, s.id AS source_id, s.user_id AS owner_id, s.title, s.title_enc, s.enc,
              u.display_name AS owner_name
       FROM share_invites i
       JOIN sources s ON s.id = i.source_id
       JOIN users u ON u.id = s.user_id
       WHERE i.token = ?1`,
  )
    .bind(token)
    .first<{
      expires_at: string;
      source_id: string;
      owner_id: string;
      title: string;
      title_enc: string | null;
      enc: number;
      owner_name: string | null;
    }>();
  if (row && row.expires_at > nowIso()) {
    // 0023: sources.title é Classe C — sem decifrar aqui a prévia (tela DESLOGADA) mostraria
    // título em branco pra quem ainda nem entrou (mesmo pacto de noteInvitePreview abaixo).
    const title = await decryptTitle(c.env.DB, c.env, "sources", {
      id: row.source_id,
      user_id: row.owner_id,
      title: row.title,
      title_enc: row.title_enc,
      enc: row.enc,
    });
    return c.json({ invite: { title, owner_name: row.owner_name } });
  }

  const copy = await copyInvitePreview(c.env, c.env.DB, token);
  if (copy && !copy.accepted_by) {
    return c.json({ invite: { title: copy.title, owner_name: copy.sender_name, mode: "copy" } });
  }

  // fallback: convite de PÁGINA/PASTA do Caderno (note_invites) — mesma tela /invite/:token
  const note = await noteInvitePreview(c.env, c.env.DB, token);
  if (note) return c.json({ invite: { title: note.title, owner_name: note.owner_name } });

  return c.json({ error: "invite_invalid" }, 404);
});

/** GET /invites/:token — prévia calma do convite (título + quem convida) p/ a tela de aceite. */
shareRoutes.get("/invites/:token", async (c) => {
  const userId = c.var.userId;
  const token = c.req.param("token");
  const row = await c.env.DB.prepare(
    `SELECT i.source_id, i.expires_at, s.title, s.title_enc, s.enc, s.user_id AS owner_id,
              u.display_name AS owner_name
       FROM share_invites i
       JOIN sources s ON s.id = i.source_id
       JOIN users u ON u.id = s.user_id
       WHERE i.token = ?1`,
  )
    .bind(token)
    .first<{
      source_id: string;
      expires_at: string;
      title: string;
      title_enc: string | null;
      enc: number;
      owner_id: string;
      owner_name: string | null;
    }>();
  if (row && row.expires_at > nowIso()) {
    const already =
      row.owner_id === userId ||
      (await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 AND user_id = ?2")
        .bind(row.source_id, userId)
        .first()) !== null;
    // 0023: mesma decifra da prévia pública acima — o título nunca deve chegar em branco aqui.
    const title = await decryptTitle(c.env.DB, c.env, "sources", {
      id: row.source_id,
      user_id: row.owner_id,
      title: row.title,
      title_enc: row.title_enc,
      enc: row.enc,
    });
    return c.json({
      invite: { title, owner_name: row.owner_name, source_id: row.source_id, already },
    });
  }

  const copy = await copyInvitePreview(c.env, c.env.DB, token);
  if (copy) {
    if (copy.accepted_by && copy.accepted_by !== userId) {
      return c.json({ error: "invite_invalid" }, 404);
    }
    return c.json({
      invite: {
        title: copy.title,
        owner_name: copy.sender_name,
        source_id: copy.accepted_source_id ?? undefined,
        already: copy.accepted_by === userId,
        mode: "copy",
      },
    });
  }

  // fallback: convite de nó do Caderno — a UI navega pra `target` (/writing) em vez de /source/:id
  const note = await noteInvitePreview(c.env, c.env.DB, token);
  if (note) {
    const already =
      note.owner_id === userId ||
      (await c.env.DB.prepare("SELECT 1 FROM note_page_members WHERE note_page_id = ?1 AND user_id = ?2")
        .bind(note.note_page_id, userId)
        .first()) !== null;
    return c.json({
      invite: { title: note.title, owner_name: note.owner_name, target: "/writing", already },
    });
  }

  return c.json({ error: "invite_invalid" }, 404);
});

/** POST /invites/:token/accept — entra na fonte como 'editor'. Idempotente (quem já é membro
 *  ou é o dono não duplica). Exige sessão: é o passo que fecha o growth loop (o convidado
 *  cria conta e ENTÃO aceita). */
shareRoutes.post("/invites/:token/accept", async (c) => {
  const userId = c.var.userId;
  const token = c.req.param("token");

  const inv = await c.env.DB.prepare(
    `SELECT i.source_id, i.expires_at, s.user_id AS owner_id
       FROM share_invites i JOIN sources s ON s.id = i.source_id WHERE i.token = ?1`,
  )
    .bind(token)
    .first<{ source_id: string; expires_at: string; owner_id: string }>();
  if (inv && inv.expires_at > nowIso()) {
    if (inv.owner_id === userId) return c.json({ source_id: inv.source_id, joined: false });

    const already = await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 AND user_id = ?2")
      .bind(inv.source_id, userId)
      .first();
    if (already) return c.json({ source_id: inv.source_id, joined: false });

    const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(inv.source_id)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= LIMITS.membersPerSource) {
      return c.json({ error: "limit_reached", limit: "members" }, 422);
    }

    // A leitura acima só evita trabalho no caminho comum. Dois isolates ainda podem passar por
    // ela antes de qualquer INSERT; a PK (source_id, user_id) é a barreira de verdade. OR IGNORE
    // transforma essa corrida no segundo retorno idempotente, nunca em 500.
    const inserted = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO source_members (source_id, user_id, role)
                VALUES (?1, ?2, 'editor') RETURNING user_id`,
    )
      .bind(inv.source_id, userId)
      .first<{ user_id: string }>();
    // D1 pode reportar em meta.changes o último efeito de um trigger. Tarefas têm um trigger de
    // versionamento de sync, então RETURNING é a prova da linha inserida e mantém a corrida
    // idempotente: uma chamada recebe a linha; a outra recebe null.
    const joined = inserted !== null;
    return c.json({ source_id: inv.source_id, joined }, joined ? 201 : 200);
  }

  const copy = await copyInvitePreview(c.env, c.env.DB, token);
  if (copy) {
    if (copy.accepted_by === userId && copy.accepted_source_id) {
      return c.json({ source_id: copy.accepted_source_id, copied: false });
    }
    if (copy.accepted_by) return c.json({ error: "invite_invalid" }, 404);

    const built = await buildSourceCopy(c.env.DB, c.env, copy.source_id, userId, copy.created_by);
    if (!built.ok) {
      if (built.status === 409) return c.json(built.body, 409);
      if (built.status === 422) return c.json(built.body, 422);
      return c.json({ error: "invite_invalid" }, 404);
    }

    const copiedSourceId = built.copy.source.id;
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO copy_invite_acceptances (token, accepted_by, accepted_source_id)
           VALUES (?1, ?2, ?3)`,
        ).bind(token, userId, copiedSourceId),
        ...built.copy.statements,
      ]);
    } catch (error) {
      // Uma aceitação concorrente pode vencer o UNIQUE(token). Se foi esta mesma conta,
      // o fluxo continua idempotente; qualquer outro erro preserva o rollback do batch.
      const accepted = await c.env.DB.prepare(
        "SELECT accepted_by, accepted_source_id FROM copy_invite_acceptances WHERE token = ?1",
      )
        .bind(token)
        .first<{ accepted_by: string; accepted_source_id: string }>();
      if (accepted?.accepted_by === userId) {
        return c.json({ source_id: accepted.accepted_source_id, copied: false });
      }
      throw error;
    }
    return c.json({ source_id: copiedSourceId, copied: true }, 201);
  }

  // fallback: aceitar convite de nó do Caderno → entra em note_page_members (idempotente).
  const note = await noteInvitePreview(c.env, c.env.DB, token);
  if (note) {
    if (note.owner_id === userId) return c.json({ target: "/writing", joined: false });

    const already = await c.env.DB.prepare("SELECT 1 FROM note_page_members WHERE note_page_id = ?1 AND user_id = ?2")
      .bind(note.note_page_id, userId)
      .first();
    if (already) return c.json({ target: "/writing", joined: false });

    const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM note_page_members WHERE note_page_id = ?1")
      .bind(note.note_page_id)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= LIMITS.membersPerSource) {
      return c.json({ error: "limit_reached", limit: "members" }, 422);
    }

    await c.env.DB.prepare("INSERT INTO note_page_members (note_page_id, user_id, role) VALUES (?1, ?2, 'editor')")
      .bind(note.note_page_id, userId)
      .run();
    return c.json({ target: "/writing", joined: true }, 201);
  }

  return c.json({ error: "invite_invalid" }, 404);
});

async function copyInvitePreview(
  env: Env,
  db: D1Database,
  token: string,
): Promise<{
  source_id: string;
  created_by: string;
  title: string;
  sender_name: string | null;
  accepted_by: string | null;
  accepted_source_id: string | null;
} | null> {
  const row = await db
    .prepare(
      `SELECT ci.source_id, ci.created_by, ci.expires_at,
            s.user_id AS owner_id, s.title, s.title_enc, s.enc,
            u.display_name AS sender_name,
            ca.accepted_by, ca.accepted_source_id
     FROM copy_invites ci
     JOIN sources s ON s.id = ci.source_id
     JOIN users u ON u.id = ci.created_by
     LEFT JOIN copy_invite_acceptances ca ON ca.token = ci.token
     WHERE ci.token = ?1`,
    )
    .bind(token)
    .first<{
      source_id: string;
      created_by: string;
      expires_at: string;
      owner_id: string;
      title: string;
      title_enc: string | null;
      enc: number;
      sender_name: string | null;
      accepted_by: string | null;
      accepted_source_id: string | null;
    }>();
  if (!row || row.expires_at <= nowIso()) return null;
  const title = await decryptTitle(db, env, "sources", {
    id: row.source_id,
    user_id: row.owner_id,
    title: row.title,
    title_enc: row.title_enc,
    enc: row.enc,
  });
  return {
    source_id: row.source_id,
    created_by: row.created_by,
    title,
    sender_name: row.sender_name,
    accepted_by: row.accepted_by,
    accepted_source_id: row.accepted_source_id,
  };
}

/** Prévia de um convite de nó do Caderno (note_invites), viva. Compartilha a lógica das 3 rotas
 *  unificadas /invite-preview e /invites/:token[/accept] — o MESMO link resolve fonte OU Caderno.
 *
 *  0021: se a página estiver no regime 'server' (cifra do Worker), `title` vem vazio do banco —
 *  decifra aqui com a DEK do DONO (np.user_id) antes de devolver, senão a prévia do convite
 *  mostraria um título em branco pra quem ainda nem entrou. Regime 'e2e' não decifra (comportamento
 *  de sempre: o Worker não tem a chave). */
async function noteInvitePreview(
  env: Env,
  db: D1Database,
  token: string,
): Promise<{ note_page_id: string; owner_id: string; title: string; owner_name: string | null } | null> {
  const row = await db
    .prepare(
      `SELECT i.note_page_id, i.expires_at, np.title, np.title_enc, np.enc, np.enc_mode,
              np.user_id AS owner_id, u.display_name AS owner_name
       FROM note_invites i
       JOIN note_pages np ON np.id = i.note_page_id
       JOIN users u ON u.id = np.user_id
       WHERE i.token = ?1`,
    )
    .bind(token)
    .first<{
      note_page_id: string;
      expires_at: string;
      title: string;
      title_enc: string | null;
      enc: number;
      enc_mode: "e2e" | "server";
      owner_id: string;
      owner_name: string | null;
    }>();
  if (!row || row.expires_at <= nowIso()) return null;

  let title = row.title;
  if (row.enc === 1 && row.enc_mode === "server" && row.title_enc) {
    const dek = await getOrCreateDek(db, env, row.owner_id);
    if (dek) title = await decryptField(row.title_enc, dek, "note_pages", row.note_page_id, "title");
  }
  return { note_page_id: row.note_page_id, owner_id: row.owner_id, title, owner_name: row.owner_name };
}
