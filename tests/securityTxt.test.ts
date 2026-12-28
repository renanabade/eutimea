// tests/securityTxt.test.ts — o security.txt não pode vencer sem ninguém ver.
//
// (O texto mora em worker/securityTxt.ts e não em public/: a camada de assets do Cloudflare
// responde 500 em pasta que começa com ponto — ver o comentário lá.)
//
// A razão de existir: o `Expires` é campo OBRIGATÓRIO na RFC 9116, e um arquivo vencido é pior
// que arquivo nenhum — ele anuncia, no endereço que pesquisador de segurança consulta primeiro,
// que aqui ninguém cuida disto. Como o vencimento é daqui a um ano, é exatamente o tipo de coisa
// que ninguém lembra. Este teste falha 30 dias ANTES, transformando o esquecimento em tarefa.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ARQUIVO = path.join(ROOT, "worker/securityTxt.ts");
const AVISO_DIAS = 30;

describe("security.txt", () => {
  const texto = readFileSync(ARQUIVO, "utf8");
  const campo = (nome: string) =>
    texto
      .split("\n")
      .find((l) => l.trim().toLowerCase().startsWith(`${nome.toLowerCase()}:`))
      ?.split(":")
      .slice(1)
      .join(":")
      .trim();

  it("tem os campos que a RFC 9116 exige", () => {
    expect(campo("Contact"), "Contact é obrigatório").toBeTruthy();
    expect(campo("Contact")).toContain("@");
    expect(campo("Expires"), "Expires é obrigatório").toBeTruthy();
    expect(campo("Canonical")).toBe("https://eutimea.com/.well-known/security.txt");
  });

  it(`ainda vale, e com mais de ${AVISO_DIAS} dias de folga`, () => {
    const vence = new Date(campo("Expires")!);
    expect(Number.isNaN(vence.getTime()), "Expires precisa ser data ISO 8601").toBe(false);

    const diasQueFaltam = Math.floor((vence.getTime() - Date.now()) / 86_400_000);
    const dia = vence.toISOString().slice(0, 10);
    const venceu = diasQueFaltam < 0;

    // A mensagem é o aviso INTEIRO: daqui a um ano ninguém vai lembrar do contexto, e este texto
    // é a única coisa que vai aparecer na tela. Por isso ela traz o passo a passo, não só o fato.
    expect(
      diasQueFaltam,
      [
        "",
        venceu
          ? `⚠️  O security.txt VENCEU em ${dia} (há ${-diasQueFaltam} dias).`
          : `⚠️  O security.txt vence em ${diasQueFaltam} dia(s), em ${dia}.`,
        "",
        "COMO RENOVAR (2 minutos):",
        "  1. abra worker/securityTxt.ts e troque a data do campo `Expires` por daqui a ~1 ano",
        "     (mesmo formato: AAAA-MM-DDT00:00:00.000Z)",
        "  2. npm test        → este teste volta verde",
        "  3. npm run deploy  → só o deploy publica; commitar não basta",
        "",
        "POR QUE NÃO DÁ PRA DEIXAR PRA DEPOIS: vencido, o arquivo diz 'aqui ninguém cuida de",
        "segurança' no endereço que pesquisador consulta primeiro — é pior do que não ter arquivo.",
        "E não afrouxe este teste pra silenciar o aviso: ele é o único que existe.",
        "",
      ].join("\n"),
    ).toBeGreaterThan(AVISO_DIAS);
  });

  it("diz, com todas as letras, que não há recompensa", () => {
    // é a pergunta que mais chega; sem a linha, o e-mail vira fila de scanner cobrando bounty
    expect(texto.toUpperCase()).toContain("NÃO HÁ RECOMPENSA");
  });
});
