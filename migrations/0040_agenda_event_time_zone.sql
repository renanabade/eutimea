-- NULL preserva o contrato legado de tempo de parede. Um fuso IANA presente ancora eventos
-- novos num instante compartilhável sem reinterpretar nenhuma linha já existente.
ALTER TABLE agenda_events ADD COLUMN time_zone TEXT;
