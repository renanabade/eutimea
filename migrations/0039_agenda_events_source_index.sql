-- A leitura da Agenda passou a filtrar por FONTE (a autorização virou subconsulta de dono-ou-membro
-- dentro da própria consulta, em vez de um sourceAccess antes dela). Só existiam índices por
-- user_id e por series_id, então a busca por source_id caía em varredura da tabela inteira:
-- invisível com 78 eventos, caro com dois anos de uso.
--
-- (source_id, date) e não só (source_id): a mesma consulta testa a janela de datas logo em
-- seguida, e com a data DENTRO do índice o SQLite decide sem ir buscar a linha.
--
-- Aditiva: cria índice, não toca dado nem esquema. Nada a reverter se precisar.
CREATE INDEX IF NOT EXISTS idx_agenda_events_source_date ON agenda_events(source_id, date);

-- As exceções ficam como estão de propósito: o UNIQUE (series_id, original_date) já indexa a
-- busca por série, que é como a rota lê. Um índice (user_id, series_id) por cima só daria ao
-- planejador a opção de entrar pela pessoa e varrer as exceções dela — pior, não melhor.
