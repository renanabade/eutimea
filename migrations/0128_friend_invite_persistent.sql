-- Link de convite de amigo persistente (R2-03). Antes, cada toque em "Convidar um amigo" trocava o
-- token_hash e quebrava todos os convites já enviados. Agora o link da conta é guardado para ser
-- devolvido de novo; só "Gerar novo link" (POST /friends/invite com rotate) o troca.
--
-- Aditiva: o código anterior continua lendo e escrevendo só token_hash. O token guardado só é
-- devolvido quando o hash dele ainda é o token_hash da linha (um Worker antigo que trocou o hash
-- deixa o token velho para trás, e ele é ignorado). Mesmo padrão de note_invites.token: é um
-- convite (capacidade), não expressão da pessoa, então fica fora da Classe C.
ALTER TABLE friend_invites ADD COLUMN token TEXT;
