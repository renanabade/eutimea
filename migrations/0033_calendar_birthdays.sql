-- Aniversarios sao eventos anuais, mas preservam uma identidade propria para a interface e sync.
-- O nome continua em title/title_enc; birth_year e opcional e nao participa da expansao.
ALTER TABLE agenda_events ADD COLUMN event_kind TEXT NOT NULL DEFAULT 'event'
  CHECK (event_kind IN ('event', 'birthday'));
ALTER TABLE agenda_events ADD COLUMN birth_year INTEGER;

