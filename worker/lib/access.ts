// worker/lib/access.ts — acesso a fonte no mundo COMPARTILHADO (fase 1, 2026-07-06).
//
// O CONTRATO §9 ("todo query filtra user_id") evolui aqui, num lugar só: uma fonte é
// acessível se o usuário é o DONO (sources.user_id) ou MEMBRO (source_members). TODA rota
// que mexe em fonte/item/marca passa por esta função — nunca reimplementar o critério
// inline (é o jeito de um esquecimento virar vazamento entre contas).

export type SourceRole = "owner" | "member";

export interface SourceAccess {
  role: SourceRole;
  /** dono da fonte — itens criados por membro gravam user_id do DONO (a fonte é a casa;
   *  limites e queries por dono continuam consistentes). */
  ownerId: string;
  /** tipo da fonte (ex.: 'reading_list') — de graça nesta MESMA query, pra regras específicas
   *  de tipo (ex.: marcar "lido" limpa o destaque, CONTRACTS §6) não precisarem de um SELECT à
   *  parte. Ausente em noteAccess (nó do Caderno não tem "tipo de fonte"). */
  type?: string;
  /** Calendário assinado por link (#75): somente leitura para eventos, exceções e importação. */
  subscribed?: boolean;
}

/** Papel do usuário na fonte, ou null se ela não existe / não é dele / não é compartilhada
 *  com ele. Query única, sempre escopada pelos DOIS ids (CONTRACTS §9). */
export async function sourceAccess(db: D1Database, sourceId: string, userId: string): Promise<SourceAccess | null> {
  const row = await db
    .prepare(
      `SELECT s.user_id AS owner_id, s.type AS type,
              CASE WHEN s.user_id = ?2 THEN 'owner' ELSE 'member' END AS role
       FROM sources s
       LEFT JOIN source_members m ON m.source_id = s.id AND m.user_id = ?2
       WHERE s.id = ?1 AND (s.user_id = ?2 OR m.user_id IS NOT NULL)`,
    )
    .bind(sourceId, userId)
    .first<{ owner_id: string; role: SourceRole; type: string }>();
  if (!row) return null;
  // Só calendário pode ser assinatura por link; as outras fontes não pagam a consulta.
  const subscribed =
    row.type === "calendar" &&
    !!(await db.prepare("SELECT 1 FROM calendar_subscriptions WHERE source_id = ?1").bind(sourceId).first());
  return { role: row.role, ownerId: row.owner_id, type: row.type, subscribed };
}

/** Ids das fontes COMPARTILHADAS que o usuário enxerga nas DUAS pontas — as que outros
 *  dividiram com ele (é membro) E as suas próprias que têm convidados — p/ ampliar as
 *  consultas de completion ("quem marcou") sem abrir o resto do banco. Numa fonte
 *  compartilhada a marca é estado comum: ver quem marcou vale pro dono e pro membro. */
export async function sharedSourceIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT source_id FROM source_members WHERE user_id = ?1
       UNION
       SELECT m.source_id FROM source_members m
       JOIN sources s ON s.id = m.source_id
       WHERE s.user_id = ?1`,
    )
    .bind(userId)
    .all<{ source_id: string }>();
  return rows.results.map((r) => r.source_id);
}

// ── Caderno (note_pages) — MESMO contrato §9, mas a unidade é o NÓ da árvore ───────────
// Compartilhar uma PASTA compartilha a subárvore: o acesso de um nó SOBE pelos ancestrais.
// Toda rota de note_pages que não seja "criar na minha raiz" passa por noteAccess — nunca
// checar `user_id = ?` inline numa página que pode ser de galho compartilhado (vazaria diário).

/** Papel do usuário NESTE nó do Caderno, ou null se ele não existe / não é dele / nem de um
 *  galho compartilhado com ele. É DONO se a página é sua; é MEMBRO se ele consta em
 *  note_page_members do próprio nó OU de qualquer ANCESTRAL (a pasta compartilhada carrega
 *  os descendentes). A CTE sobe a corrente de parent_id (UNION dedup → termina mesmo com
 *  ciclo pré-guarda); a árvore é mono-dono (isValidParent trava parent de outro no POST e no
 *  PATCH-move). O passo recursivo AINDA filtra pelo dono da página (defense-in-depth, como
 *  wouldCycle): se um parent_id apontar pra conta ALHEIA (bug futuro / linha envenenada), a
 *  subida PARA na fronteira e uma membership na árvore do outro NÃO vaza a página deste dono. */
export async function noteAccess(db: D1Database, pageId: string, userId: string): Promise<SourceAccess | null> {
  const row = await db
    .prepare(noteAccessQuery("np.user_id AS owner_id, CASE WHEN np.user_id=?2 THEN 'owner' ELSE 'member' END AS role"))
    .bind(pageId, userId)
    .first<{ owner_id: string; role: SourceRole }>();
  return row ? { role: row.role, ownerId: row.owner_id } : null;
}

/** Internal, static projection only. Read the row and authorize it in the same statement,
 * so a membership revoked between separate queries cannot expose private content. */
export function noteAccessQuery(projection: string): string {
  return `WITH RECURSIVE chain(id, parent_id) AS (
         SELECT id, parent_id FROM note_pages WHERE id = ?1
         UNION
         SELECT np.id, np.parent_id FROM note_pages np JOIN chain c ON np.id = c.parent_id
         WHERE np.user_id = (SELECT user_id FROM note_pages WHERE id = ?1)
       )
       SELECT ${projection} FROM note_pages np
       WHERE np.id=?1 AND (np.user_id=?2 OR EXISTS(
           SELECT 1 FROM note_page_members m JOIN chain c ON c.id = m.note_page_id
           WHERE m.user_id = ?2
         ))`;
}
