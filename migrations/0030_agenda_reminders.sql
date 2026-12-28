-- 0030_agenda_reminders.sql — lembrete por e-mail de um evento da agenda.
--
-- ADITIVA: coluna nova aceitando NULL e tabela nova. Quem já usa não muda nada — sem lembrete
-- configurado, `remind_days` é NULL e o cron não vê o evento (CONTRACTS/deploy: subir não
-- derruba sessão nem perde dado).
--
-- POR QUE UMA COLUNA E NÃO O payload_json: o cron varre TODOS os usuários procurando o que
-- vence hoje. Filtrar por coluna indexada lê só as linhas que pediram lembrete; filtrar por
-- JSON obrigaria a ler a agenda inteira da base a cada hora.
--
-- `remind_days` é a antecedência EM DIAS: 0 = no dia, 1 = um dia antes, 2 = dois dias antes.
-- UM lembrete por evento, de propósito (docs: "a cada 2 dias, e mais um" é o começo de um app
-- que cutuca). O formato é o mesmo do TRIGGER do VALARM (RFC 5545), então o lembrete viaja no
-- export ICS e volta no import — ver shared/ics.ts.
ALTER TABLE agenda_events ADD COLUMN remind_days INTEGER;

-- Índice PARCIAL: só indexa quem pediu lembrete, que é a minoria das linhas. É exatamente a
-- varredura do cron (worker/reminders.ts).
CREATE INDEX idx_agenda_events_remind ON agenda_events(remind_days) WHERE remind_days IS NOT NULL;

-- Idempotência do envio. A recorrência NUNCA é materializada em linhas (CONTRACTS §7) — o cron
-- expande em memória —, então o que se registra aqui é o par (evento, dia da ocorrência) já
-- avisado. A PK faz o trabalho: rodar o cron duas vezes na mesma hora não manda dois e-mails.
CREATE TABLE agenda_reminders_sent (
  event_id        TEXT NOT NULL REFERENCES agenda_events(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  occurrence_date TEXT NOT NULL,                          -- 'YYYY-MM-DD' do dia do evento
  sent_at         TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (event_id, occurrence_date)
);
-- varredura de limpeza e §9 (todo query filtra por user_id)
CREATE INDEX idx_agenda_reminders_sent_user ON agenda_reminders_sent(user_id, occurrence_date);
