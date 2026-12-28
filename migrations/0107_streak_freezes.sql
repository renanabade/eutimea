-- Congelamento e recuperação da sequência da conta (ARCHITECTURE.md §13, shared/accountStreak.ts).
-- Um dia programado sem crédito que foi congelado ou recuperado fica gravado e atravessa a
-- sequência para sempre: perder o Premium (menos congelamentos guardados) nunca reabre um dia.
CREATE TABLE streak_freezes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('freeze', 'repair')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date)
);

-- Congelamento e recuperação valem só para dias depois desta data, fixada na primeira leitura da
-- conta (a véspera dela) e nunca movida: o passado não ganha nada retroativo.
ALTER TABLE account_streak_state ADD COLUMN processed_through TEXT;
