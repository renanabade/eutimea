#!/usr/bin/env node
// scripts/gerar-chave-resgate.mjs — gera O par de chaves de RESGATE da cifra de conteúdo.
//
// POR QUE ISTO EXISTE
// A CONTENT_KEK embrulha a DEK de cada conta. Ela mora num Workers Secret e é o ÚNICO caminho
// para o conteúdo cifrado — o backup não ajuda, porque o dump do D1 guarda ciphertext e DEKs
// embrulhadas. Perder a KEK não perde os bytes: perde o ACESSO a eles, de todo mundo, para sempre.
//
// Este par transforma esse risco ilimitado em limitado. Cada DEK passa a ser embrulhada DUAS vezes:
// uma com a KEK operacional (usada a cada request) e outra com a PÚBLICA daqui. Se a operacional
// sumir, a privada daqui reabre tudo.
//
// POR QUE ASSIMÉTRICO, E NÃO UMA SEGUNDA SENHA
// Uma segunda chave simétrica teria que estar no `env` do Worker para embrulhar DEK nova — ou seja,
// no mesmo lugar que a primeira, sujeita ao mesmo acidente. O envelope viraria teatro. Com um par:
// a PÚBLICA vai pro Worker (é pública, vazar não significa nada) e a PRIVADA nunca encosta na
// Cloudflare.
//
// POR QUE ISTO NÃO ENFRAQUECE A CIFRA
// O modelo de ameaça declarado em docs/ENCRYPTION.md é "quem tem acesso ao banco não pode ler
// conteúdo" — a queixa que abriu tudo foi abrir o console do D1 e ler compromissos reais. A chave
// privada não está no D1 nem no Worker. Quem dumpar o banco continua sem ler nada.
//
// COMO RODAR
//   node scripts/gerar-chave-resgate.mjs
// Não toca na rede, não lê nem escreve no banco, não fala com a Cloudflare. Só gera e imprime.

import { webcrypto as crypto } from "node:crypto";

const b64 = (buf) => Buffer.from(buf).toString("base64");

// RSA-OAEP 3072/SHA-256. Escolhas, com o porquê:
//  • ASSIMÉTRICO com uma chamada só de `encrypt` — o Worker não precisa gerar par efêmero nem
//    derivar segredo compartilhado a cada DEK. ECDH permitiria chave privada de 32 bytes
//    (escrevível à mão), mas ao custo de ECIES: par efêmero por embrulho, KDF, dois blobs a
//    guardar. Em código que segura chave de gente real, menos peça móvel vale mais que um cofre
//    mais confortável.
//  • 3072 e não 2048: este par precisa continuar válido enquanto o conteúdo existir, e conteúdo
//    de rotina pessoal é para durar anos. 3072 é a folga barata; o preço é ~1KB a mais no cofre.
//  • RSA-OAEP embute o próprio aleatório, então o embrulho não carrega IV — diferente do
//    `eutk1.<iv>.<ct>` da KEK operacional. Por isso o prefixo próprio, `eutr1.<ct>`.
const par = await crypto.subtle.generateKey(
  { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["encrypt", "decrypt"],
);

const publicaSpki = b64(await crypto.subtle.exportKey("spki", par.publicKey));
const privadaPkcs8 = b64(await crypto.subtle.exportKey("pkcs8", par.privateKey));

// Impressão digital: SHA-256 da chave PÚBLICA, 16 hex. Aparece nos DOIS lados. Serve para conferir,
// daqui a dois anos, que o papel do cofre é o par da chave que está no ar — sem precisar testar a
// privada (o que exigiria expô-la).
const digest = await crypto.subtle.digest("SHA-256", Buffer.from(publicaSpki, "base64"));
const impressao = Buffer.from(digest).toString("hex").slice(0, 16);

const linha = "─".repeat(78);

console.log(`
${linha}
 CHAVE DE RESGATE DA CIFRA — eutimea
 impressão digital: ${impressao}
${linha}

1 · PÚBLICA — vai pro wrangler.toml, em [vars]. NÃO é segredo.

   Ela é pública por desenho: serve só para FECHAR o envelope. Fica versionada de
   propósito, para que dê para ver, lendo o repositório, qual chave de resgate está
   em vigor — e para que trocá-la seja um commit visível, nunca um ajuste silencioso.

[vars]
CONTENT_KEK_RESCUE_PUB = "${publicaSpki}"
CONTENT_KEK_RESCUE_FP  = "${impressao}"

${linha}

2 · PRIVADA — para o cofre. NUNCA na Cloudflare, NUNCA no repositório, NUNCA no .env.

   Quem tem isto abre o conteúdo de TODAS as contas, se também tiver uma cópia do banco.
   Guarde em dois lugares independentes (gerenciador de senhas + algo offline: folha
   impressa, pendrive num cofre). Dois lugares que possam se perder pelo MESMO motivo
   — duas pastas do mesmo computador, dois arquivos do mesmo drive — contam como um.

   impressão digital: ${impressao}

${privadaPkcs8}

${linha}

3 · CONFIRA ANTES DE SEGUIR

   [ ] a privada está em dois lugares independentes
   [ ] a impressão digital ${impressao} está anotada junto das duas cópias
   [ ] você consegue LER a cópia offline (imprimiu de verdade? o pendrive monta?)
   [ ] esta janela de terminal vai ser fechada e o histórico não guarda o que foi impresso

   Uma chave de resgate que ninguém sabe se ainda abre é um arquivo, não um resgate.
   O teste de round-trip completo vive em tests/, e o procedimento de uso em
   docs/ENCRYPTION.md — leia antes de precisar.

${linha}
`);
