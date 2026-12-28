-- Desafio da semana em dupla (ARCHITECTURE.md §13): a semana em que a conta e um amigo contaram o
-- dia juntos em 5 dias. Uma linha por conta e semana (segunda, no fuso da conta), gravada uma vez;
-- rende XP e não volta atrás. Não guarda com qual amigo foi.
CREATE TABLE duo_weeks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  completed_on TEXT NOT NULL,
  PRIMARY KEY (user_id, week_start)
);
