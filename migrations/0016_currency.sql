-- 0016 · currency — moeda de EXIBIÇÃO por conta (AJ1: antes travada em BRL pro mundo todo).
--
-- O que muda: só a MÁSCARA visual dos preços (Compras/Hoje). O DADO gravado continua número
-- puro no payload do item (preço/quantidade em `source_items`) — trocar a moeda nunca reescreve
-- valor, só o símbolo/agrupamento com que ele é lido (src/lib/money.ts → Intl.NumberFormat).
--
-- ADITIVA (deploy-safety): coluna nova NULL, zero linhas tocadas. NULL = 'BRL' legado — quem já
-- existe continua vendo R$ exatamente como antes; só quem escolher no Ajustes grava outra moeda.
-- Validada contra lista curada de ~20 ISO-4217 no schema (shared/schemas.ts: CURRENCY_CODES).

ALTER TABLE users ADD COLUMN currency TEXT;
