# eutimea

Sua rotina num lugar só: o **Hoje** reúne hábitos, tarefas, compromissos e aulas do dia, e o
**Ritmo semanal** ajuda a manter o que você quer repetir.

*eutimea is a routine and habits app: one Today screen for habits, tasks, events and classes, with
offline support and server-side content encryption. The code and docs are in Portuguese; the
interface speaks Portuguese, English, Spanish, German, French and Italian.*

Versão hospedada: [eutimea.com](https://eutimea.com)

## O que tem

- **Hoje:** o que há para fazer agora, vindo das outras telas.
- **Ritmo semanal:** hábitos por dia da semana, com sequência.
- **Tarefas, Calendário, Compras e Estudos** (grade de aulas, provas e revisões).
- **Compartilhar** uma lista com amigos, com convite e aceite.
- Funciona sem internet e sincroniza depois.
- Seis idiomas, tema claro e escuro.

## Tecnologia

React 19, TypeScript e TanStack no cliente; Hono em Cloudflare Workers; D1 (SQLite) no servidor;
Dexie para as réplicas offline cifradas; Capacitor no Android e no iOS.

## Rodar no seu computador

Precisa do Node 22 ou mais novo. No Windows, também do Visual C++ Redistributable. Não precisa de
conta na Cloudflare nem de nenhuma chave.

```bash
npm run setup:local
npm run dev:all
```

Abra <http://localhost:5173>. O banco é local. Sem serviço de e-mail, os códigos de confirmação
aparecem no terminal. Para uma conta com dados de exemplo, rode `npm run prototype:seed` com o app
no ar.

## Testar

```bash
npm run verify
```

Roda a checagem de tipos, os testes e um build de desenvolvimento.

## Hospedar o seu

1. `npx wrangler d1 create eutimea` e cole o id no `wrangler.toml`.
2. Preencha o `wrangler.toml` (domínio, remetente de e-mail) e copie `.env.example` para
   `.env.production`.
3. Defina os segredos com `npx wrangler secret put`. A lista comentada está em `.dev.vars.example`.
   Defina `CONTENT_KEK` antes de receber contas: sem ela o conteúdo fica gravado sem cifra. Leia
   [docs/CIFRA.md](docs/CIFRA.md).
4. `npm run db:apply:remote` e depois `npm run deploy`.

O código ainda cita `eutimea.com` em links, política de privacidade, termos e nos apps nativos.
Troque pelo seu endereço e pelos seus dados antes de abrir para outras pessoas: a política publicada
identifica quem opera a versão oficial, não a sua.

## Documentação

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): decisões estruturais.
- [docs/CONTRACTS.md](docs/CONTRACTS.md): regras que não podem quebrar.
- [docs/BANCO.md](docs/BANCO.md): migrations e dados.
- [docs/CIFRA.md](docs/CIFRA.md): cifra de conteúdo e resgate de chave.
- [CONTRIBUTING.md](CONTRIBUTING.md): como contribuir.

## Segurança

Achou uma falha? Escreva para support@eutimea.com em vez de abrir uma issue pública.

## Licença

Código sob [AGPL-3.0](LICENSE): quem modificar e oferecer o app pela rede precisa publicar as
próprias mudanças. O nome eutimea e o logotipo identificam o projeto oficial e não fazem parte da
licença; use outro nome e outra marca na sua versão. Fontes e temas de terceiros mantêm as licenças
deles, em [public/licenses](public/licenses).
