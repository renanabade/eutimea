# Mudar o banco — o que precisa ser sabido antes

Como se muda o esquema do D1 sem quebrar quem já está usando. Irmão de `CONTRACTS.md` (o que o
dado nunca pode violar) e de `CIFRA.md` (classificação e operação da cifra). O que cada migration
faz está no cabeçalho do próprio `migrations/NNNN_*.sql`.

---

## O fato que governa todo o resto

**Rollback do Worker não desfaz o D1.** Uma versão do Worker registra código, config e bindings —
não registra o estado do banco. `wrangler rollback` volta o código e deixa o esquema onde estava.

> A partir do momento em que uma migration é aplicada em produção, voltar a versão anterior do
> Worker significa **rodar código velho sobre esquema novo**. Se o código velho não sabe operar
> sobre o esquema novo, o rollback deixou de ser uma saída.

---

## O método: expand → migrate → contract

Toda mudança incompatível vira **três** entregas, nunca uma (o *Parallel Change* do Fowler).

| passo | o que entra | o que o código velho vê |
|---|---|---|
| **expand** | a estrutura NOVA, ao lado da velha. Nada é removido. | não vê diferença — continua lendo a velha |
| **migrate** | o código passa a escrever nas duas e ler da nova; os dados antigos são convertidos | funciona, porque a velha continua sendo escrita |
| **contract** | a estrutura velha sai | já não existe código velho no ar |

Entre `expand` e `contract` o rollback continua funcionando. Fora desse método, ele não funciona.

Exemplo no repo: a `0019` adicionou `title_enc`/`body_enc` **ao lado** das colunas claras, com um
flag `enc` decidindo qual vale. Claro e cifrado coexistiram até o commit que esvaziou o claro.

---

## Por que não existe `down.sql`

Todas as migrations são forward-only, e **isso é deliberado**. Down migration automática em
produção costuma ser escrita sem teste, roda no pior momento e destrói o dado que a subida criou.
A pergunta útil é:

> **Se eu publicar código B + migration B e precisar voltar o Worker para A em cinco minutos, A
> ainda consegue operar sobre o esquema novo?**

Se sim, não há down migration a escrever. Se não, a mudança não estava pronta: falta quebrá-la em
expand/migrate/contract.

---

## Regras aprendidas

- **Ordem de publicação:** backup verificável → `npm run db:apply:remote` → `npm run deploy`. A
  migration vem antes do Worker que depende dela. Quando ela concede ou preserva um direito (como a
  `0049`, de temas), inverter a ordem faz alguém perder o direito.
- **Coluna nova que o Worker anterior não conhece:** o `INSERT` do Worker não a cita (valor novo
  entra por `UPDATE` no mesmo `batch`), para o Worker anterior seguir gravando no schema novo.
- **Campo novo em documento sincronizado:** clientes web antigos recusam o campo no pull estrito até
  recarregar. Isso é aceito, mas precisa ser previsto na entrega.
- **Migration com bootstrap e triggers** se aplica inteira, como uma unidade. Nunca rodar instruções
  avulsas com tráfego entre elas.
- **Domínio novo a partir de dado legado** (ex.: `0088`, Leitura): copia preservando IDs e ciphertext
  byte a byte, registra o contexto original da cifra (`crypto_table`) e usa triggers para espelhar
  escritas de clientes antigos. Nunca recifrar com o nome novo da tabela.
- **Sync de ferramenta nova** segue o trio existente: `<x>_sync_clock`, `<x>_sync_versions`
  (com tombstones) e `<x>_sync_receipts`, sem reescrever os dados existentes.
- **Métricas** guardam só nomes enumerados e datas, nunca conteúdo; respeitam o opt-out (que apaga
  as linhas), entram na exportação e saem na exclusão de conta.
- **`DROP` ou rebuild de tabela** (padrão do SQLite para trocar restrição: cria a nova, copia, dropa
  a velha) exige backup datado imediatamente antes, conferir a janela do Time Travel (30 dias, Workers
  Paid) e saber o que o código velho faz sem a tabela. Time Travel e o `.enc` fora da Cloudflare são
  redes diferentes; nenhuma substitui a outra.

---

## O que os testes provam, e o que não provam

`tests/helpers/worker.ts` sobe um D1 efêmero e aplica **a mesma cadeia de migrations que o
wrangler roda**. Prova que a cadeia executa do zero, na ordem, sem erro.

**Não prova que ela preserva dado**, porque o banco começa vazio. Uma migration que apaga uma coluna
com conteúdo passa verde. Mudança que converte ou move dado precisa de teste que **semeie o estado
antigo** e confira o conteúdo depois (como `tests/agendaCrypto.test.ts` e
`tests/financeSyncMigration.test.ts`). Backfill de direito se prova por teste de rota com dado
semeado, não pela migration.

---

## Escopo por conta

`CONTRACTS.md §9`: o D1 não tem row-level security. Tabela nova com dado de pessoa leva
`user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` e índice por `user_id`, ou chega ao
dono por uma tabela-mãe com cascata. Toda leitura filtra pela conta da sessão ou passa por
`sourceAccess`. Uma query sem filtro não falha: devolve dado de outra pessoa.

Coluna que guarda id de conta sem FK com cascata (os `<x>_sync_versions.owner_id`, o recurso
`user_neurons:<id>` do orçamento do Assistente) precisa de uma linha explícita no `DELETE /me`
(`worker/routes/auth.ts`), senão sobrevive à exclusão da conta. `tests/account.test.ts` confere.

---

## Conteúdo do usuário vai cifrado

Texto que a pessoa escreveu é **Classe C** (`CIFRA.md`): coluna clara + `<coluna>_enc` + flag `enc`.
Estrutura (ids, posições, datas, cores, contagens) fica em claro. Tabela ou coluna nova de texto
pessoal precisa:

- entrar em `worker/lib/exportCrypto.ts` e na query do `GET /auth/export`, senão a exportação
  entrega ciphertext ou omite o dado;
- ganhar marcador em `tests/dumpSemTextoClaro.test.ts`, senão o teste passa sem olhar a coluna;
- entrar nos SELECTs de `sourceCopy` / `sourceTransfer`, que **recifram** ao mudar de dono (uma
  lista de colunas escrita à mão já esqueceu uma coluna e apagou o local das exceções de agenda).

---

## A chave, e o que acontece se ela sumir

`CONTENT_KEK` (Workers Secret) embrulha uma DEK por conta em `content_keys`. **O backup não cobre a
perda da KEK.** Desde a `0045`, cada DEK tem um segundo envelope fechado por uma chave pública de
resgate cuja privada nunca encosta na Cloudflare:

- gerar o par: `node scripts/gerar-chave-resgate.mjs`
- o dia ruim: `node scripts/resgate-cifra.mjs` (procedimento no cabeçalho do arquivo)
- o caminho inteiro é provado por `tests/kekResgate.test.ts`; se ele sumir, o resgate vira promessa

Trocar a chave de resgate é rodar `POST /api/admin/crypto/rescue-backfill`, sem migration nova.

---

## Antes de aplicar em produção

- [ ] `npm run verify` verde (o mesmo que o CI e o `deploy` chamam)
- [ ] a mudança é aditiva, **ou** foi quebrada em expand/migrate/contract
- [ ] código velho opera sobre o esquema novo, ou o rollback foi conscientemente descartado
- [ ] toda query nova filtra pela conta da sessão
- [ ] texto pessoal novo entrou no `exportCrypto`, no export e no `dumpSemTextoClaro`
- [ ] se converte dado: existe teste que semeia o estado antigo e confere o conteúdo depois
- [ ] backup verificável de agora (`npm run backup`), com segunda cópia
- [ ] OK explícito do dono para `npm run db:apply:remote`, que é separado do `npm run deploy`
