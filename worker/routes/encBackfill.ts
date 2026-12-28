// worker/routes/encBackfill.ts — POST /enc/backfill CONSOLIDADO (docs/ENCRYPTION.md, Tarefa B).
//
// Por que UMA rota pra todas as tabelas em vez de uma por tabela (como note_pages/agenda já
// tinham): quem opera isto é o dono, contra CADA conta, depois de ligar CONTENT_KEK em produção.
// Com 7 tabelas de Classe C (note_pages, agenda_events, agenda_exceptions, sources, source_items,
// categories, scenarios), rodar uma por tabela vira 7 chamadas HTTP por conta — aqui é 1. O corpo
// da resposta detalha por tabela (`by_table`) pra quem quiser auditar o que converteu.
//
// A lógica em si mora em worker/lib/backfill.ts (`backfillUser`) — função PURA reusada também pelo
// Workflow que converte TODAS as contas de uma vez (worker/workflows/cryptoBackfill.ts, item D da
// revisão de segurança pré-produção: essa rota aqui é escopada à conta LOGADA e ninguém a chama
// pra contas que nunca voltam a logar, então o Workflow é o único caminho que fecha 100%).
//
// As rotas antigas (POST /writing/enc/backfill, POST /agenda/enc/backfill) continuam existindo —
// não removidas nesta rodada porque tests/writingCrypto.test.ts e tests/agendaCrypto.test.ts já
// as cobrem por nome; esta rota nova é o caminho recomendado daqui pra frente.

import { Hono } from "hono";
import type { AppBindings } from "../env";
import { backfillUser } from "../lib/backfill";

export const encBackfillRoutes = new Hono<AppBindings>();

encBackfillRoutes.post("/backfill", async (c) => {
  const result = await backfillUser(c.env.DB, c.env, c.var.userId);
  if ("disabled" in result) return c.json({ error: "encryption_disabled" }, 422); // sem CONTENT_KEK
  return c.json(result);
});
