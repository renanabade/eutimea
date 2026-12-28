// worker/securityTxt.ts — /.well-known/security.txt (RFC 9116).
//
// ┌──────────────────────────────────────────────────────────────────────────────────────────┐
// │  ESTE ARQUIVO VENCE.  Expires: 2027-08-13                                                │
// │                                                                                          │
// │  COMO RENOVAR (3 passos, 2 minutos):                                                     │
// │    1. troque a data do campo `Expires` abaixo por daqui a ~1 ano, no mesmo formato        │
// │       ISO com Z no fim  →  AAAA-MM-DDT00:00:00.000Z                                      │
// │    2. `npm test` (o guarda tests/securityTxt.test.ts tem que voltar verde)                │
// │    3. `npm run deploy` — só o deploy publica; commitar não basta                          │
// │                                                                                          │
// │  POR QUE IMPORTA:  vencido, este arquivo diz "aqui ninguém cuida de segurança" no exato   │
// │  endereço que pesquisador consulta primeiro. É PIOR do que não ter arquivo nenhum — vira  │
// │  sinal de projeto abandonado, e quem acharia um buraco não escreve; publica.              │
// │                                                                                          │
// │  QUEM AVISA:  tests/securityTxt.test.ts falha 30 DIAS ANTES, com estes passos na          │
// │  mensagem. Como `npm test` roda antes de todo commit, o aviso chega sozinho — você não    │
// │  precisa lembrar desta data. Se o teste falhar por causa dela, é só fazer os 3 passos.    │
// │  NÃO desligue nem afrouxe esse teste pra "resolver depois": ele é o único aviso que       │
// │  existe, e sem ele o vencimento passa em silêncio.                                        │
// └──────────────────────────────────────────────────────────────────────────────────────────┘
//
// Por que o texto mora AQUI e não em `public/`: a camada de assets do Cloudflare não serve pasta
// que começa com ponto. O arquivo existe no build (`dist/.well-known/security.txt`) e mesmo assim
// a requisição volta **500** — não 404, e sem passar pelo `onError` do Worker, então nem log fica.
// Medido: o MESMO arquivo em `/wellknown/` responde 200 e em `/.well-known/` responde 500. Servir
// do Worker tira a dependência desse comportamento e é uma rota a menos pra descobrir quebrada
// só quando um pesquisador de segurança não achar o endereço.

export const SECURITY_TXT = `# eutimea — como falar comigo sobre segurança (RFC 9116)
#
# O eutimea é escrito por uma pessoa só. Não há equipe de plantão nem programa de
# recompensa: há alguém que lê, responde e conserta. Se você achou algo que expõe
# dado de quem usa o app, me escreva — eu quero saber.

Contact: mailto:support@eutimea.com

Expires: 2027-08-13T00:00:00.000Z

Preferred-Languages: pt, en

Canonical: https://eutimea.com/.well-known/security.txt

Policy: https://eutimea.com/privacy

# NÃO HÁ RECOMPENSA FINANCEIRA. Nem por relatório, nem por severidade, nem "a critério".
# Está escrito aqui porque é a pergunta que mais chega e a resposta não muda: este é um
# projeto gratuito e independente, sem orçamento pra isso. Relatório automático de
# scanner cobrando pagamento vai ficar sem resposta.
#
# O que ajuda de verdade, na ordem: o passo a passo pra reproduzir, o que você conseguiu
# ver ou fazer que não deveria, e o horário aproximado (pra eu achar nos registros).
#
# Por favor, não teste em conta que não é sua. Crie uma no eutimea.com e use ela — o
# cadastro é livre e leva um minuto.
`;
