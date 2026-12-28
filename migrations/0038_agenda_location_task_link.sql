-- Agenda: local é conteúdo digitado pela pessoa (Classe C), então segue o mesmo par
-- claro/cifrado do título. A lista vinculada é estrutural e some sem apagar o evento.
ALTER TABLE agenda_events ADD COLUMN location TEXT;
ALTER TABLE agenda_events ADD COLUMN location_enc TEXT;
ALTER TABLE agenda_events ADD COLUMN task_source_id TEXT REFERENCES sources(id) ON DELETE SET NULL;

-- Uma ocorrência modificada pode ter local próprio; o texto também fica cifrado.
ALTER TABLE agenda_exceptions ADD COLUMN location_enc TEXT;

CREATE INDEX idx_agenda_events_task_source ON agenda_events(task_source_id)
  WHERE task_source_id IS NOT NULL;
