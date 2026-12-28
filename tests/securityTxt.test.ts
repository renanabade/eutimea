// tests/securityTxt.test.ts: security.txt cannot expire without anyone seeing.
//
// (The text lives in worker/securityTxt.ts and not in public/: the Cloudflare assets layer answers 500 for a folder
// starting with a dot; see the comment there.)
//
// The reason to exist: `Expires` is a REQUIRED field in RFC 9116, and an expired file is worse than no file. It
// announces, at the address security researchers check first, that nobody here takes care of this. Since the expiry
// is a year from now, it is exactly the kind of thing nobody remembers. This test fails 30 days BEFORE, turning
// forgetfulness into a task.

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

  it("has the fields RFC 9116 requires", () => {
    expect(campo("Contact"), "Contact é obrigatório").toBeTruthy();
    expect(campo("Contact")).toContain("@");
    expect(campo("Expires"), "Expires é obrigatório").toBeTruthy();
    expect(campo("Canonical")).toBe("https://eutimea.com/.well-known/security.txt");
  });

  it(`is still valid, with more than ${AVISO_DIAS} days to spare`, () => {
    const vence = new Date(campo("Expires")!);
    expect(Number.isNaN(vence.getTime()), "Expires precisa ser data ISO 8601").toBe(false);

    const diasQueFaltam = Math.floor((vence.getTime() - Date.now()) / 86_400_000);
    const dia = vence.toISOString().slice(0, 10);
    const venceu = diasQueFaltam < 0;

    // The message is the ENTIRE warning: a year from now nobody will remember the context, and this text is the
    // only thing that will show on screen. That is why it carries the step by step, not just the fact.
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

  it("states, in so many words, that there is no reward", () => {
    // it is the question that arrives most; without the line, the email turns into a queue of scanners demanding a
    // bounty
    expect(texto.toUpperCase()).toContain("NÃO HÁ RECOMPENSA");
  });
});
