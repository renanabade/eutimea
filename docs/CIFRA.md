# Cifra de conteúdo — o que é, e o que fazer no dia ruim

> Documento único da cifra. Substituiu os antigos `PLANO_CIFRA.md`, `RUNBOOK_CIFRA.md`,
> `CHECKLIST_CIFRA.md` e os três `BRIEFING_CIFRA*.md` (estão no git).
>
> **O que saiu daqui, e por quê.** O cutover de 18 passos (KEK gerada, segredos no ar, estado
> `off`→`active`, backfill, auditoria do dump, `/privacy` reescrita) aconteceu **uma vez**, em
> agosto de 2026, e terminou. Ele está no git em `b97c28d:docs/CIFRA.md`, íntegro.
> Procedimento que já rodou e não roda de novo é história — e história num arquivo do disco é pior
> que história no git, porque parece instrução atual.
>
> Fica aqui o que ainda se executa ou se consulta: **como o dado é classificado**, **como a chave é
> arquitetada**, e **o resgate**.
>
> Irmãos: `CONTRACTS.md` (o que o dado nunca pode violar) · `BANCO.md` (como mudar o esquema sem
> quebrar quem já está usando).

---

## Coluna nova de texto pessoal: as três obrigações

Antes de qualquer outra coisa, porque é o erro que este projeto já cometeu. Uma coluna nova de
Classe C precisa das **três**, e nenhuma delas grita sozinha se faltar:

1. entrar em `worker/lib/exportCrypto.ts` — senão o export de LGPD entrega **ciphertext cru** ao
   usuário. Aconteceu com os sidecars da grade.
2. ganhar marcador em `tests/dumpSemTextoClaro.test.ts` — senão o critério de aceite abaixo passa
   verde **sem nunca olhar a coluna nova**.
3. entrar no SELECT de `sourceCopy` / `sourceTransfer`, que **recifram** ao mudar de dono — ali uma
   lista de colunas escrita à mão já esqueceu uma coluna e apagou o local das exceções de agenda em
   toda transferência.

---

Imagens do Caderno (`note_image_chunks.data`, migration `0118`): cifradas por pedaço com a DEK da
conta dona da página; entram na exportação como lista com endereço de download (os bytes não cabem
no JSON) e no teste de dump; a página nunca muda de dono, então não há recifra por transferência.

## Dois REGIMES, não cifra empilhada

Leitura independente (`0088`): livros novos cifram título e payload completo, inclusive tags,
com AAD `reading_books`; estantes novas cifram o título com AAD `reading_shelves`. Linhas migradas
mantêm IDs e ciphertext byte a byte; `crypto_table` registra `source_items` ou `sources` para
decifração e exportação. Não recifrar usando o nome novo da tabela. A configuração legada de
categorias é preservada como já estava, enquanto tags novas ficam no payload cifrado. O export
inclui o domínio novo e a exclusão de conta remove suas linhas via FK. Não há transferência de
livros nativos por `sourceTransfer`; livros legados continuam recebendo as atualizações recifradas
do caminho antigo pelo espelhamento da migração.

```
enc_mode = 'server'  (padrão, todas as contas)
  browser --TLS--> Worker --AES-GCM(DEK)--> D1 (ciphertext)

enc_mode = 'e2e'     (futuro, opcional)
  browser --AES-GCM(MK do usuário)--> Worker (já recebe ciphertext) --> D1
```

Nunca `AES_server(AES_e2e(texto))`. Um regime por conta. Isso economiza a maior parte da
complexidade.

## As três classes de dado

**Classe A — identidade operacional** (permanece em claro; suporte precisa):
`user_id`, e-mail, `display_name`, provider, status da conta, datas de criação.

**Classe B — metadado funcional** (permanece em claro; o Worker precisa computar):
`date`, `start_time`, `end_time`, `recurrence_json`, `position`, `hidden`, flags, `tone`,
`completion_log` inteiro. ✅ Verificado: `source_key` é composta só de IDs e datas
(`sourceKey(sourceId, occurrence, itemId)`) — nunca embute texto do usuário.
Vaza metadado real (quando/com que frequência há compromisso) — **tem que constar na `/privacy`**.

**Classe C — expressão do usuário** (cifrada SEMPRE, antes de entrar no D1).
A regra é deliberadamente absoluta, para não virar decisão caso a caso sobre se "Academia" é
sensível o bastante:

> **Toda string cuja origem seja "o usuário escreveu ou nomeou isto" é cifrada.**

| Tabela | Colunas |
|---|---|
| `note_pages` | `title`, `body` |
| `agenda_events` | `title`, `location` |
| `agenda_exceptions` | `payload_json` (título/local do dia, separados em colunas cifradas) |
| `source_items` | `title`, `payload_json` |
| `sources` | `title`; `sections_label_json`/`sections_label_enc` (rótulo das seções de Tarefas); `planner_text_json`/`planner_text_enc` (rótulos de matérias, sala/professor e nomes personalizados de Estudos) |
| `categories` | `name` |
| `scenarios` | `name` |
| `finance_subscriptions` | `name`, `card_label`, `note` (Financeiro V1, 0050) |
| `assistant_conversations` | `title` (0069) |
| `assistant_messages` | `content`, `result_json` (resposta, assinatura e recibo; 0069) |

Conversas da Assistente são privadas da conta: não participam de cópia, compartilhamento ou
transferência de fontes. Título, falas e resultado são cifrados com o contexto da própria
tabela/linha/campo; o export os decifra e a exclusão da conta remove as duas tabelas.

**Fora da Classe C, por exceção justificada:** `suggestions.text` — é escrito *para o operador*;
cifrar com chave que ele não usa impediria o destinatário legítimo de ler. Fica claro, dito na tela.

**Fechado em 0025** (`migrations/0025_tasks_section_id.sql`): a última tabela com texto claro —
`sources.config_json.sections`/`section_links` (Tarefas) misturavam o NOME da seção com o
IDENTIFICADOR usado pra vincular item↔seção. Migrado pro modelo `{id, label}` (mesmo de
`shelves`/`disciplines`): `config_json` guarda só o ID (referência estrutural); o rótulo cifra à
parte, num mapa `{id: label}` nas colunas novas acima. Ver o comentário "TAREFAS: seções por ID"
em `worker/lib/sourceCrypto.ts`.

**Fechado em 0041** (`migrations/0041_planner_config_crypto.sql`): a grade de Estudos permanece
na configuração da fonte e nunca vira item/check. Dias, horários, cores e ids continuam em
`config_json`; somente as strings escritas pela pessoa saem para um mapa cifrado, gravado
atomicamente com a estrutura. Mutações usam intenção estreita + `config_version`, evitando que
duas abas sobrescrevam a grade inteira uma da outra.

## Arquitetura de chave (envelope KEK/DEK)

```
CONTENT_KEK  (Workers Secret — `wrangler secret put`, NUNCA no D1)
     │ wrap
     ▼
DEK por (user_id, scope)  → content_keys.wrapped_key   [tabela já existe, migration 0019]
     │ AES-256-GCM
     ▼
conteúdo → colunas *_enc
```

A chave raiz **não está no D1**. Um dump completo do banco não contém a KEK — é o que torna o dump
inútil. Rotacionar a KEK re-embrulha as DEKs, sem recifrar uma linha de conteúdo.

Segredo via `wrangler secret put CONTENT_KEK`, mesmo padrão já usado por `STRIPE_SECRET_KEY` e
`TURNSTILE_SECRET_KEY`. (O Secrets Store da Cloudflare seria um upgrade posterior; o padrão da casa
hoje é Workers Secret e não vale introduzir infra nova nesta fase.)

**AAD obrigatória** em cada campo, como já faz `src/lib/crypto/envelope.ts`:
`<rowId>:<campo>:<versão>` — transplantar ciphertext entre linhas ou campos falha no GCM.


## Critério de aceite (automatizável)

> Exportar o D1 inteiro e verificar que **nenhuma string de Classe C aparece em claro** no dump.

Isso vira teste/script, não inspeção manual. É a tradução literal da queixa que abriu tudo:
abrir o banco e não conseguir ler a vida de ninguém.


## O que a limitação é, e como falar dela

Isto **não** torna o dono incapaz de ler o conteúdo. Quem pode publicar código no Worker pode
publicar código que decifra. O que muda é o degrau:

```
antes:  abrir o D1 → clicar na tabela → ler o diário de alguém
depois: obter permissão de deploy → alterar o software deliberadamente →
        publicar código malicioso → extrair conteúdo
```

É uma diferença enorme, e é honesta. A promessa a escrever na `/privacy` é
**"seu conteúdo pessoal não fica armazenado em texto legível no banco de dados"** — nunca
"nem nós conseguimos ler". Essa segunda frase só valeria no modo E2E.

Também vira política de acesso real: um futuro suporte pode ter acesso a identidade e status sem
receber junto agenda, notas e listas. Privacidade por arquitetura, não por regra de conduta.


---

# A CHAVE DE RESGATE (migrations/0045_kek_rescue.sql)

Escrito depois do cutover, em 2026-08-26. O runbook acima levou a cifra ao ar; esta parte trata do
que acontece se a chave que a sustenta se perder.

## O problema que ela fecha

A `CONTENT_KEK` embrulha a DEK de cada conta. **O backup não cobre a perda dela** — o dump do D1
guarda ciphertext e DEKs embrulhadas, então sem a KEK um backup perfeito é ilegível. O cabeçalho do
`scripts/backup-d1.mjs` já dizia: *"perder a senha do backup não afeta a conta rodando; perder a
CONTENT_KEK, sim."* Um segredo, guardado num lugar só, era ponto único de falha para o conteúdo de
todas as contas.

Cada DEK passa a ter **dois** envelopes: o operacional (AES-GCM com a KEK, usado a cada request) e
o de resgate (RSA-OAEP com uma pública cuja privada nunca encosta na Cloudflare).

Isso não enfraquece o modelo de ameaça. Ele é *"quem tem acesso ao banco não pode ler conteúdo"* —
e a privada não está no banco nem no Worker. Quem dumpar o D1 continua sem ler nada.

## Cerimônia inicial — uma vez, e com calma

1. `node scripts/gerar-chave-resgate.mjs` — não toca na rede, só imprime.
2. A **privada** vai para dois lugares independentes. Dois que possam se perder pelo mesmo motivo
   (duas pastas do mesmo computador, dois arquivos do mesmo drive) contam como um.
3. A **pública** e a impressão digital entram em `[vars]` no `wrangler.toml` — versionadas de
   propósito: dá para ver, lendo o repositório, qual chave de resgate está em vigor.
4. `npm run deploy`.
5. **Selftest antes de qualquer outra coisa:**
   ```
   curl -X POST https://eutimea.com/api/admin/crypto/selftest \
     -H "x-crypto-admin-secret: $CRYPTO_ADMIN_SECRET" \
     -H "Origin: https://eutimea.com"
   ```
   `checks.rescue_ok` tem que ser `true` e `rescue_fingerprint` tem que bater com o papel do cofre.
   `false` significa pública e impressão digital de pares diferentes — o erro mais fácil de cometer
   e o mais caro de descobrir tarde, porque tudo continuaria cifrando lindamente e só falharia no
   dia do resgate.
6. **Backfill das DEKs que já existem** (nasceram antes da 0045, com envelope de resgate nulo):
   ```
   curl -X POST https://eutimea.com/api/admin/crypto/rescue-backfill \
     -H "x-crypto-admin-secret: $CRYPTO_ADMIN_SECRET" \
     -H "Origin: https://eutimea.com"
   ```
   Repita até `remaining` chegar a zero. `unreadable > 0` significa linha que a KEK atual não abre —
   é problema anterior, não deste backfill, e não some sozinho.

O `Origin` desses dois comandos não é decoração: `app.use("*", csrf())` (worker/index.ts) recusa
POST sem ele quando o corpo é de formulário, texto puro ou sem Content-Type, que é o caso destes
comandos (um POST JSON sem Origin passa; quem o barra no navegador é o SameSite e o preflight). A
recusa vem do middleware — `403 Forbidden` em texto puro, sem o
`{"error":"forbidden"}` que a rota devolveria. Os dois 403 são indistinguíveis no terminal, e o
primeiro palpite é sempre "o segredo está errado".

## O dia ruim

O procedimento completo, passo a passo, vive no cabeçalho de `scripts/resgate-cifra.mjs` — de
propósito: se este repositório sumir, o arquivo do script ainda carrega as instruções.

Em resumo: exporta `content_keys`, roda o script com a privada, põe a **KEK nova no ar antes** de
aplicar o SQL, aplica, e confere **abrindo o app e lendo uma nota**. "O SQL aplicou" não é prova.

A chave de resgate não se gasta: ela serve de novo no próximo dia ruim.

## O ensaio

`tests/kekResgate.test.ts` percorre o caminho com dado sintético. Antes de confiar no resgate,
ensaie também com um backup seu, num ambiente descartável: decifre o `.enc`, restaure num D1 local,
exporte `content_keys` do banco restaurado, rode `resgate-cifra.mjs` com a privada, aplique o SQL,
suba o Worker com a KEK nova e leia uma nota pela API.

Dois controles separam sucesso de falso positivo: a coluna em claro precisa estar vazia (senão o
texto legível pode ter vindo dela) e uma KEK errada precisa responder 503
`encrypted_content_unavailable`. Confira forma e contagem, nunca imprima o conteúdo, e destrua no
fim o dump em claro e as chaves usadas.

### Repetir

Vale repetir depois de qualquer mudança na cifra, na `0045` ou no formato dos envelopes — e a cada
troca de chave de resgate. O procedimento é o do cabeçalho de `scripts/resgate-cifra.mjs`, com o
passo 5 apontando para um `wrangler dev --persist-to` em vez de produção.

## Trocar a chave de resgate

Gerar par novo → atualizar `[vars]` → deploy → selftest → rodar o backfill de novo. A seleção pega
quem tem envelope fechado por pública antiga (`rescue_fp` diferente do env), então não há migration
nem passo especial. É a mesma máquina que a rotação de KEK deste documento projetou para rotação de
KEK e que só agora existe.

## O que sustenta tudo isto

`tests/kekResgate.test.ts` percorre o caminho inteiro: a conta nasce com dois envelopes, a KEK some
(e o app recusa com 503, como projetado), a privada reabre a DEK **em Node puro, fora do Worker**,
re-embrulha com uma chave nova, e o conteúdo volta legível — enquanto a antiga deixa de valer.

Se aquele arquivo for apagado ou afrouxado, o resgate volta a ser uma promessa. Um resgate que
ninguém tentou usar é um arquivo, não um resgate.

## Backup verificável pelo arquivo cifrado

`npm run backup` cifra o export antes da validação, decifra o arquivo produzido e restaura essa
cópia num SQLite descartável (`node:sqlite`), não num D1. Compara SHA-256 do SQL original e restaurado; tabela obrigatória ausente
falha. Dumps e banco temporário são removidos em `finally`, inclusive nas falhas comuns. Interrupção
forçada do processo ou da máquina ainda exige inspecionar o diretório temporário.

`npm run backup -- --verify caminho.sql.enc` repete a restauração sem acessar produção.
`BACKUP_PASSPHRASE_FILE` lê a senha de um arquivo local protegido; `BACKUP_PASSPHRASE` e prompt
oculto continuam disponíveis. `BACKUP_SECONDARY_DIR` cria uma segunda cópia e compara o hash;
sem ele, o comando informa a pendência. Cabe ao operador escolher um destino independente.
O formato OpenSSL histórico é preservado e um `.json` acompanha cada backup verificado.
Retenção permanece manual: últimos dez backups verificados. A senha do backup não substitui
as chaves de conteúdo e de resgate; testar o SQL não prova a recuperação dessas chaves.
