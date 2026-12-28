-- 0015 · demo_caderno — CONTA-MASCOTE (Scott): o Caderno estava mudo (E1, CHECKLIST_ANALISE;
-- memória "o Scott é uma conta INTEIRA"). Aditiva sobre 0002/0009 (mesmo dono demo-user, mesma
-- convenção de IDs fixos 'demo-'); INSERT OR IGNORE por PK — rodar 2× não duplica.
--
-- O Histórico (completion_log) NÃO entra aqui de propósito: uma data ABSOLUTA gravada agora
-- fica velha em algumas semanas (a conta-vitrine precisa parecer viva pra sempre, não só no dia
-- do deploy). Por isso o Histórico do Scott é SINTETIZADO por offset relativo a "hoje", no mesmo
-- padrão que /demo/completion e /demo/agenda já usam — ver HISTORY_SEED em worker/routes/demo.ts.
--
-- Tudo abaixo é DADO DO USUÁRIO (verbatim, locale-agnóstico) — nunca passa por i18n (CONTRACTS §8).
-- Sem apóstrofo de propósito (evita escapar aspa simples dentro do literal SQL).

INSERT OR IGNORE INTO note_pages (id, user_id, parent_id, kind, title, body, position) VALUES
  ('demo-note-receita', 'demo-user', NULL, 'page', 'Receita: biscoito de abóbora do Scott',
   'Uma xícara de abóbora cozida e amassada, uma xícara de farinha de aveia, um ovo. Misturar tudo, moldar bolinhas achatadas e assar a 180 graus por 20 minutos.

Ele senta bonito esperando sair do forno — finge que não está esperando, mas está.', 0),
  ('demo-note-passeios', 'demo-user', NULL, 'page', 'Diário de passeios',
   'Terça — parou pra cheirar o mesmo poste três vezes. Achou um graveto perfeito e trouxe pra casa.

Quinta — caminhada até a praça. Cochilou no meio do caminho de volta.

Sábado — chuva fina, só a volta do quarteirão. Ele não pisa em poça, sempre dá a volta por fora.', 1),
  ('demo-note-nomes', 'demo-user', NULL, 'page', 'Nomes que quase demos a ele',
   'Rocket. Simba. Café. Trovão (ele tem medo de trovão, então esse não colou).

Ficou Scott mesmo — o nome já parecia dele antes de ele chegar.', 2);
