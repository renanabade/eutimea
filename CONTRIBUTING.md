# Contribuir

Para mudanças grandes, abra uma issue antes: assim a gente combina o caminho.

## Preparar

`npm run setup:local` e `npm run dev:all`. Detalhes no [README](README.md).

## Antes de enviar

- `npm run format` formata o código (Prettier).
- `npm run verify` precisa passar; ele também confere a formatação.
- Mexeu em persistência, sincronização ou migration: rode também
  `npm run test:d1 -- tests/arquivo.test.ts`, que usa o D1 real.
- Mudou uma tela: confira em 320px de largura, no modo escuro, num idioma longo (alemão ou francês)
  e com toque. Nada pode depender só de hover.

## Dados

- O D1 não tem RLS. A identidade vem da sessão e toda query filtra por dono ou por acesso
  compartilhado explícito. Nunca confie em `user_id` vindo do cliente.
- Mudança de schema é aditiva e compatível com clientes offline antigos. Não edite migration já
  publicada; crie outra.
- Preserve IDs e o contexto criptográfico de tabela, linha e campo ([docs/CIFRA.md](docs/CIFRA.md)).
- Conclusão usa `source_key` e `src/lib/completion.ts`, não estado local do componente.
- Dado real e segredo não entram em log, teste nem commit. Use contas `@example.test`.

## Interface

- Texto visível passa por `t()` e muda nos seis idiomas juntos. O que a pessoa escreve, não.
- O estilo de uma tela fica no CSS Module dela; controles comuns ficam em `src/components`.
- Apagar algo pede confirmação na própria interface, nunca com `confirm()` do navegador.

## Testes

A suíte guarda contratos: rotas, acesso entre contas, cifra, migrations, sincronização e regras de
datas. Escreva teste para regra desse tipo ou para um defeito reproduzido.

Ao contribuir, você concorda em licenciar sua mudança sob a [AGPL-3.0](LICENSE).
