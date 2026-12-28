// worker/securityTxt.ts: /.well-known/security.txt (RFC 9116).
//
// THIS FILE EXPIRES. Expires: 2027-08-13
//
// HOW TO RENEW (3 steps, 2 minutes):
//   1. change the date of the `Expires` field below to ~1 year from now, in the same ISO format with Z at the end →
//      YYYY-MM-DDT00:00:00.000Z
//   2. `npm test` (the guard tests/securityTxt.test.ts must be green again)
//   3. `npm run deploy`: only the deploy publishes; committing is not enough
//
// WHY IT MATTERS: once expired, this file says "nobody looks after security here" at the exact address a researcher
// checks first. It is WORSE than having no file at all: it becomes a sign of an abandoned project, and whoever
// would find a hole does not write; they publish.
//
// WHO WARNS: tests/securityTxt.test.ts fails 30 DAYS BEFORE, with these steps in the message. Since `npm test` runs
// before every commit, the warning arrives on its own: you do not need to remember this date. If the test fails
// because of it, just do the 3 steps. Do NOT disable or loosen that test to "deal with it later": it is the only
// warning there is, and without it the expiry passes in silence.
//
// Why the text lives HERE and not in `public/`: Cloudflare's assets layer does not serve folders starting with a
// dot. The file exists in the build (`dist/.well-known/security.txt`) and even so the request returns **500**, not
// 404, and without going through the Worker's `onError`, so not even a log remains. Measured: the SAME file under
// `/wellknown/` answers 200 and under `/.well-known/` answers 500. Serving it from the Worker removes the
// dependency on that behavior and is one route fewer to discover broken only when a security researcher fails to
// find the address.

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
