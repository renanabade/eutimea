-- Retorno OAuth nativo: o callback roda no Browser, sem sessão, e quem aprova o consentimento pode
-- não ser quem criou o state. A conexão fica PENDENTE no recibo (selada com GOOGLE_TOKEN_KEK) e só é
-- gravada em google_calendar_connections pelo /native-result, com a sessão do app e o verifier.
-- Aditiva: o Worker anterior ignora a coluna; um recibo pendente que ele leia vira connection_failed.
ALTER TABLE google_calendar_native_receipts ADD COLUMN pending_enc TEXT;
