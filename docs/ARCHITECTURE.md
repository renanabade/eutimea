# eutimea — Arquitetura & Decisões

Decisões estruturais e o porquê de cada uma. Invariantes em `CONTRACTS.md`, mudança de schema em
`BANCO.md`, cifra em `CIFRA.md`. O que é descrição de tela ou rota se lê no código.

## 1. O que é

Organiza a rotina de maneira fácil e centralizada. O **Ritmo semanal** é a âncora da construção de
hábitos e o **Hoje** espelha o dia: práticas, tarefas e compromissos. As demais ferramentas são
opcionais e podem ser ocultadas.

## 2. Princípios

1. **Modular, com uma âncora.** Tudo é criável, renomeável, recolorível, reordenável e ocultável.
   A única exigência é a primeira prática do Ritmo semanal, escolhida pela própria pessoa.
2. **Dado do usuário ≠ UI.** O que a pessoa digita é locale-agnóstico; só a interface traduz
   (`CONTRACTS.md §8`).
3. **Espelho, não estado paralelo.** Hoje e Agora refletem as fontes reais; marcar em qualquer
   lugar grava a mesma chave canônica (`CONTRACTS.md §1–2`).
4. **Mutações estreitas.** Nunca gravar o estado inteiro; cada escrita é uma operação de domínio
   pequena, compartilhada por interface, Assistente e sync, com invalidação alvo (`CONTRACTS.md §10`).
5. **Constância recompensada, volta sempre possível.** Planejar e cumprir rende sequência, XP e
   recompensas; perder a sequência dói, mas existe caminho de volta conquistável e nada conquistado
   é retirado (§13).

## 3. Stack

| Camada | Escolha | Por quê |
|---|---|---|
| Host | **1 Cloudflare Worker** com Static Assets (SPA) + API `/api/*` | Um script só; o Worker controla fallback, status e metadados das páginas públicas |
| Banco | **Cloudflare D1** (SQLite), SQL à mão, sem ORM | Fonte única da verdade; consultas explícitas e auditáveis por conta |
| API | **Hono** + **Zod** | Router tipado e validação de todo corpo |
| UI | **Vite + React 19 + TypeScript** (SPA) | App client-side |
| Rotas | **TanStack Router** | Layouts aninhados; toda tela privada além do Hoje carrega sob demanda |
| Estado servidor | **TanStack Query** | Otimista com reversão e invalidação por chave |
| Estado UI | **Zustand** | Estado global pequeno (tema, idioma, painéis); nunca "feito" |
| Offline | **Dexie** (IndexedDB) | Réplicas locais cifradas por ferramenta (§6) |
| Estilo | **Tokens CSS + CSS Modules + Tailwind v4** | Tema = trocar valores de token. Telas novas usam CSS Module; as antigas ainda têm CSS global isolado por prefixo de classe |
| i18n | **i18next** (pt/en/es/de/fr/it) | Uma interface, seis idiomas; convenções regionais via `Intl` |
| Auth | Cookie de sessão HttpOnly (hash no D1), senha + Google | A sessão é a única autoridade de identidade no servidor; o cliente abre com a identidade lembrada e confirma em segundo plano |
| Mobile | **Capacitor** sobre o mesmo build (§10) | Um código para web, Android e iOS |

Código em três árvores: `src/` (cliente), `worker/` (servidor) e `shared/` (contratos, schemas e
motores usados pelos dois; o Worker importa por caminho relativo).

## 4. Modelo de conteúdo

```
Categoria (Área) ──< source_categories (M:N) >── Fonte
```

- **Área** agrupa fontes. O schema permite `parent_id`, mas a UI expõe **um nível só**; o dado não
  tranca uma volta futura. O nome visível é Áreas; os identificadores `categories` ficam.
- **Fonte** gera dado real e pode estar em várias Áreas; riscar num lugar risca em todos, porque a
  marcação é por `source_key`, nunca pela Área em que foi vista.
- **`hidden` em todo nível:** some do menu e do Hoje sem apagar dado.
- **Criação essencialista:** poucas entradas com configuração interna (variação nunca vira entrada
  nova). Ritmo, Agenda, Tarefas e Sorteio são **singleton**.
- **Onboarding:** não bloqueia. No primeiro login a conta grava `users.onboarded_at` e cai no
  Hoje; o Hoje vazio oferece a primeira prática do Ritmo (hábito e dias escolhidos pela pessoa,
  sem semana pronta), uma tarefa ou um compromisso, em cards dispensáveis (o dispensar fica em
  `users.hints_seen`). Nenhum preço aparece na entrada. A conclusão fica na conta, nunca deduzida
  do conteúdo local, porque um navegador novo tem réplica vazia.
- **Colaboração, cópia e propriedade são contratos diferentes** (`CONTRACTS.md §13`).
- **Domínios fora de `sources`:** Caderno (`note_pages`), Leitura (`reading_*`, desde a `0088`) e
  Financeiro (`finance_*`) têm tabelas próprias, mas usam as mesmas regras de acesso, cifra e sync.

## 5. Tipos de fonte (`sources.type`)

| type | comportamento | granularidade (CONTRACTS §3) |
|---|---|---|
| `rhythm` | práticas por dia da semana, em momentos (manhã/tarde/noite) **sem horário** | `week` (reset segunda) |
| `list` | itens do dia, marcáveis, reset diário | `date` |
| `tasks` | quadro persistente: seções, prioridade, subtarefas, lixeira | `identity` |
| `cycle` | tarefas por dias e intervalo de semanas, ou semanas explícitas de um ciclo (Casa) | `date` |
| `planner` | plano de semanas/dias com datas concretas (Estudos) | `date` |
| `timetable` | grade semanal; informação sem conclusão | n/a |
| `workout` | treinos em rotação A/B/C… ou dias fixos | `date` |
| `calendar` | agenda com recorrência e exceções (única que escreve linhas próprias) | n/a |
| `shopping` | lista de compras com quantidade e preço | `identity` |
| `picker` | pool de atividades; sorteia **uma** (Agora) | n/a |
| `note` | Nota simples, corpo textual próprio (não é o Caderno) | n/a |
| `reading_list` | legado; Leitura nova vive em `reading_*` (`CONTRACTS.md §6`) | `identity` |

Estrutura de fonte fica em `sources.config_json`; texto pessoal dessa configuração fica em sidecar
cifrado. Grade é informação da fonte, nunca Agenda paralela (`CONTRACTS.md §14`).

## 6. Offline e sincronização

- Cada ferramenta principal tem **réplica local cifrada** (Dexie) com fila de operações (outbox).
  A escrita aparece na hora; o servidor continua sendo a fonte da verdade, mas a tela não o espera:
  abre com a identidade e as réplicas do aparelho e o servidor reconcilia depois
  (`CONTRACTS.md §17`).
- A chave local é AES-GCM 256 **não exportável**, por conta e dispositivo. Excluir a conta apaga
  todas as réplicas e chaves do aparelho (`src/features/local/purge.ts`). Sair só fecha as réplicas:
  apagar a fila local perderia escritas offline ainda não sincronizadas.
- Uma réplica que não abre responde "não é minha" (`src/lib/localSource.ts`) e a escrita segue pela
  API, para que uma ferramenta quebrada não derrube as outras.
- Protocolo em `shared/<ferramenta>/sync.ts`, validado nos dois lados: pull por cursor de versão
  (com tombstones) e push com `operation_id` e `base_version`. O servidor aplica pela operação de
  domínio comum e devolve `applied` ou `conflict`; o recibo torna o reenvio idempotente.
- Triggers no D1 versionam também escritas vindas de rotas antigas, para nenhum cliente perder
  mudança.
- Conflito não se resolve sozinho: a pessoa escolhe entre a versão do servidor e a local.
- O Worker usa Smart Placement: o D1 fica longe do Brasil (~115 ms por consulta), então a
  requisição roda perto do banco e paga uma ida longa, não uma por consulta.
- Conhecido: o padrão está implementado por ferramenta (cliente `src/features/*/local/`, servidor
  `worker/<domínio>/sync.ts` e o trio de tabelas `<x>_sync_*`), não num motor comum. Correção no
  protocolo precisa ser replicada em todas.

## 7. Idioma, região e tempo

- Seis idiomas; escolha salva em `users.locale`. Sem escolha salva, vale o idioma do navegador e,
  se não for suportado, inglês. O inglês (`common` e features) vem embutido; os outros idiomas
  carregam sob demanda como JSON estático, guardado pelo service worker. Arquivo pequeno que o Vite
  embute como `data:` é decodificado direto, porque a CSP bloqueia `fetch` de `data:`.
- Região, fuso, início da semana, ciclo de hora e formato de data vêm do dispositivo ativo. Só o
  último contexto detectado é salvo, para jobs com o app fechado (lembretes, sincronização).
- Trocar idioma **nunca** toca em dado do usuário. A virada do Hoje segue o fuso do aparelho.
  Eventos temporizados novos guardam o fuso IANA e são projetados no fuso de quem lê; linhas
  legadas continuam flutuantes (`CONTRACTS.md §7`).
- Os seis `common.json` mantêm paridade de chaves. Não há produtos separados por país.

## 8. Temas

- Tokens **primitivos** e **semânticos**; componentes só consomem os semânticos.
- Tema por `[data-theme]` e modo claro/escuro/automático por `[data-mode]`. **tinta** é o padrão e o
  único livre. Ids são nomes de tema, nunca vocabulário de UI; rótulos visíveis vêm do i18n. O
  catálogo vive em `src/theme/applyTheme.ts` e `shared/themes.ts`; tema novo entra nos dois.
- Tema com linguagem própria (não só cor) usa `src/theme/themeCharacter.css`. Tema removido cai no
  padrão por `normalizeTheme`, sem migration.
- **Quem autoriza é o servidor:** `PATCH /me` responde 422 para tema desconhecido e 402 para tema
  pago sem direito; o seletor só desenha e abre a prévia (`CONTRACTS.md §15`).
- **Claim × plano:** claim é direito permanente de quem usava o tema antes do paywall
  (`theme_claims`); plano é acesso enquanto durar. Usar um tema pago durante a assinatura não vira
  claim, senão um mês compraria o catálogo para sempre.
- Script inline aplica tema e modo antes do CSS (`CONTRACTS.md §11`); seu hash está na CSP do
  Worker e em `public/_headers`.

## 9. Plano pago e Assistente

- O núcleo é gratuito. O Premium libera as features de `PREMIUM_FEATURES`
  (`worker/lib/entitlements.ts`). O Worker autoriza por `entitlements`, nunca pela UI; rota paga
  responde `402 premium_required` com a feature, e dado nunca some por falta de plano.
- Cobrança web pela Stripe (webhook assinado); lojas pela RevenueCat, com direitos separados.
- Troca de conta no app (D6): sair da conta (ou apagá-la) chama `Purchases.logOut()`, e o SDK não
  segue identificado como a conta anterior. Vale o padrão do RevenueCat "transfer to new App User
  ID": se outra conta restaurar com a mesma conta da loja, a compra passa para ela e a anterior
  perde o Premium. O webhook `TRANSFER` reconsulta no RevenueCat cada id de `transferred_from` e
  `transferred_to` que seja conta nossa, sem esperar a reconciliação de 6 h. A opção fica no painel
  do RevenueCat (Restore behavior); quem cuida do painel confere que segue nesse padrão.
- **Assistente:** Workers AI, coordenado por Durable Object e Workflow, com orçamento reservado
  antes de cada inferência. O modelo só escolhe tools pequenas e tipadas; `user_id`, autorização e
  cifra ficam no servidor. Escrita exige verbo explícito na mensagem atual e usa as mesmas
  operações de domínio; o recibo (`assistant_mutations`), não a resposta do modelo, prova a
  alteração. Conversas ficam cifradas, só para a própria conta. Pesquisa web (Brave) só por
  categorias fechadas e sem texto da rotina.

## 10. Apps nativos

- Capacitor empacota o mesmo `dist/`. Chamadas `/api` usam HTTP nativo para `https://eutimea.com`,
  com cookies HttpOnly do backend.
- Login no navegador do sistema; o app recebe um código curto e prova o segredo criado no aparelho.
  Nenhum token de sessão aparece em JSON, URL ou armazenamento JavaScript.
- Android desabilita backup automático e tráfego HTTP em claro.

## 11. Integrações

- **E-mail:** Cloudflare Email Service (binding `EMAIL`), só de `no-reply@eutimea.com`, sem SMTP nem
  SDK externo. Falha não expõe destinatário, código ou conteúdo nos logs.
- **Google Calendar:** sincronização autenticada em `/api/google-calendar/*`, com lotes pelo cron
  de 10 minutos; refresh tokens cifrados. ICS segue como caminho separado de importação/exportação.
- **Cifra de conteúdo:** pelo Worker, com DEK por conta, antes de entrar no D1; metadados funcionais
  em claro; E2E é futuro e opcional (`CIFRA.md`).

## 12. Riscos a vigiar

- **Granularidade da chave:** errar quebra o reset semanal ou vaza o check da semana passada.
  Propriedade testada, nunca improviso.
- **Escopo multiusuário:** D1 não tem RLS; toda query filtra pela conta da sessão ou por
  `sourceAccess`. Código e teste.
- **Estado paralelo:** fácil regredir com estado local no React. Hooks compartilhados e testes de
  contrato.
- **Recorrência** (DST, `count`, escopo "este dia" × "a série"): módulo único testado
  (`shared/recurrence.ts`).
- **Rate limit em camadas:** login, cadastro, código de cadastro, pedido de redefinição, ICS e
  Assistente usam bindings de borda (`RL_*`); o resto usa o limitador em memória, que zera por
  isolate. Contra abuso dirigido a uma conta, o limite é por conta no banco (palpites do código,
  um e-mail de redefinição a cada 2 minutos). Mudança em superfície pública revisa
  qual camada protege o endpoint.

## 13. Progressão

Decisão de 2026-11-02. O eutimea quer retenção e uso continuado, com conversão não agressiva para o
Premium; as referências são o Duolingo (sequência, congelamento, recuperação, amigos) e o Microsoft
Rewards (conjunto diário, cartões de várias etapas, níveis). A base já existe: sequência do Ritmo,
dias completos (`rhythm_day_recognitions`), marcos (`rhythm_milestones`), widgets e notificações.
Ela evolui; não ganha estrutura paralela.

- **O que aparece (2026-12-27).** A interface mostra sequência, congelamentos (agem sozinhos), pausa,
  marco no dia em que acontece e amigos sem placar. XP, níveis, troca de XP, missões, cartão da
  semana, lista de marcos, placar semanal, desafio em dupla e cutucão saíram das telas; o cutucão de
  um app antigo fica registrado, sem aviso. O servidor continua calculando e guardando tudo o que as
  regras abaixo descrevem, para os apps já instalados e para nada conquistado se perder.
- **Um ciclo central (2026-11-10).** Marcar um hábito → "Dia N de 7" na linha da sequência do Hoje
  → oferta de lembrete depois do primeiro hábito → convite de amigo → celebração no marco de 7 dias.
  No Hoje só um convite aparece por vez e sempre depois do que há para marcar. Enquanto a conta
  nunca fechou 7 dias seguidos (`best < 7`), o Progresso mostra só a sequência, a primeira semana,
  os congelamentos e os amigos; missões, cartão da semana, nível e marcos abrem depois. Se a
  sequência cai antes do dia 7, a linha volta ao dia 1 sem comentar a queda.
- **Sequência da conta.** Um dia conta com pelo menos um item **planejado** concluído: algo que já
  existia antes do início do dia local e caía nele (prática do Ritmo, tarefa com data, treino,
  entrega). Criado e concluído no mesmo dia vale pouco e não sustenta a sequência sozinho, exceto
  prática do Ritmo e treino, que contam desde o dia em que nascem (a primeira prática marcada no
  dia do cadastro é o dia 1). Dia sem nada programado no Ritmo é neutro. Hoje fica aberto até
  virar no fuso da conta.
- **Dia completo** (todo o Ritmo do dia) continua como está e passa a ser o "dia perfeito".
- **O dia é o da marca, não o da chegada.** Uma marca offline sincronizada depois conta no dia em
  que foi feita. A sequência é de quem marcou (`completion_log.user_id`), nunca da fonte
  compartilhada. Perder sequência por sync é defeito grave.
- **Gravada na marca, não recalculada na leitura.** O gancho é `setCompletion`
  (`worker/sources/completion.ts`), por onde passam interface, sync e Assistente. Leitura, Caderno e
  Financeiro não usam `completion_log` e entram com regra própria.
- **XP e níveis** (`shared/xp.ts`) derivam dos créditos da sequência, recalculados a cada leitura:
  prática do Ritmo 10, sessão de treino 15 (série 2), outro item planejado 5, criado e marcado no
  mesmo dia 1 (até 5 por dia), dia com o Ritmo completo 20. Desmarcar retira só enquanto o dia está
  aberto. Nível n começa em 50·(n−1)·n XP (100, 300, 600…); o maior nível fica gravado
  (`account_streak_state.level`) e nunca cai. Leitura é hábito: um dia com leitura registrada
  (`reading_days` ou `reading_daily_entries`) conta na sequência e soma 5 XP. Financeiro é
  organização: um dia com lançamento soma 3 XP e não sustenta a sequência. Caderno: um dia em que
  a pessoa escreveu no corpo de uma página (`writing_days`, migration `0114`, gravado depois da escrita
  aceita, sem nunca impedi-la, para quem escreveu, inclusive em galho compartilhado) soma 3 XP e não sustenta a
  sequência; renomear, mover e cifrar não contam. Conta pelo dia da chegada ao servidor e começa
  sem passado, porque `note_pages` só guarda a última edição.
- **Marcos da sequência** (`shared/accountMilestones.ts`, `account_milestones`, migration `0115`),
  como os do Duolingo: 7, 14, 30, 50, 100, 200, 365, 500 e 1000 dias seguidos. Cada um se ganha
  uma vez na vida da conta, fica gravado (a quebra não tira) e rende 50 XP. Alcançado pela
  sequência atual, é anunciado na linha do Hoje no dia (respeita `rhythm_celebrations_hidden`); o
  que a melhor sequência já tinha alcançado entra calado. O painel mostra o próximo e quanto falta.
- **Missões diárias** (`shared/missions.ts`, `daily_missions`), como as do Duolingo: três por dia,
  a primeira sempre "ganhe 30 XP", as outras duas sorteadas de forma fixa por conta e dia entre o
  que a pessoa usa (práticas do Ritmo, Ritmo completo, tarefa, leitura, treino, algo planejado antes
  do meio-dia). Gravadas na primeira leitura do dia; concluída não volta atrás. 10 XP cada, mais 20
  com as três.
- **Cartão da semana** (`shared/weeklyCard.ts`, `weekly_cards`), como os cartões do Microsoft
  Rewards: 5 dias da semana (segunda a domingo) com 2+ missões completam o cartão uma vez por
  semana; rende 1 congelamento a partir daquele dia (dentro do limite) e 50 XP.
- **XP tem função: saldo que se troca por congelamento** (`xp_spends`, migration `0123`,
  `FREEZE_PRICE_XP` em `shared/xp.ts`). O XP acumulado define o nível e nunca cai; o saldo é o
  acumulado menos o que já foi trocado. Um congelamento custa 100 XP, só abaixo do limite de
  guardados e no máximo uma troca por dia (`POST /completion/account-streak/freeze`). Faltar um dia
  nunca tira XP. XP não se compra, não se converte em nada pago e não há aposta de XP.
- **Congelamento e recuperação** se ganham, nunca se vendem. Toda conta começa com 2 congelamentos,
  ganha 1 a cada 7 dias seguidos e pode trocar saldo de XP por mais; Free guarda até 2, Premium até 5. Um dia programado sem crédito
  usa um sozinho. Sem congelamento, a quebra de uma sequência de 3+ dias pode ser recuperada com
  3 dias seguidos de crédito, uma vez a cada 30 dias, para todos. Dia congelado ou recuperado fica
  gravado (`streak_freezes`): perder o Premium não reabre nada. Só vale para dias depois da
  primeira leitura da conta (`processed_through`), sem nada retroativo.
- **Recompensas:** congelamentos e XP (missões e cartão da semana). A cada 4 cartões, no máximo uma
  vez a cada 90 dias (`shared/premiumReward.ts`, `premium_rewards`): 2 congelamentos, para todos.
  Os 7 dias de Premium no Free estão **desligados** desde 2026-11-10 (`PREMIUM_DAYS_REWARD_ENABLED`):
  Premium que expira é sentido como perda e fica perto do teste reverso. A regra antiga (linha de
  `entitlements` com `source='reward'` e validade) continua no código atrás da chave, quem já
  ganhou mantém até a validade, e a decisão se reavalia com 30 dias de produção. Assinar durante o presente converte a linha para `billing`. Selos e variações de widget ainda não existem. Tema não é recompensa (`CONTRACTS.md §15`).
- **Notificação** de sequência em risco substitui o check-in da noite; não soma uma nova. O retrato
  do widget leva `accountStreak` e `accountCredited` (`src/lib/nativeWidgets.ts`); à noite, com
  sequência de 1+ dia e o dia ainda sem crédito (nem marca feita depois do retrato), Android
  (`Notifier.kt`) e iOS (`NoticePlan.swift`) mostram "Sua sequência de N dias termina hoje".
- **Amigos** só por convite (`worker/routes/friends.ts`, migration `0111`): cada conta tem um link
  próprio, guardado como hash e trocável (`/friend/:token`); quem aceita vira amigo de quem
  convidou, e qualquer um desfaz. O amigo vê nome de exibição, número da sequência, nível e se o dia
  já contou, lidos de um retrato gravado na própria leitura da sequência
  (`account_streak_state.current_streak`/`last_credit_on`); nunca nome de item ou texto. Sem busca
  por e-mail e sem perfil público. `users.friends_hidden` (Ajustes) esconde tudo dos amigos.
- **Sequência juntos e cutucão** (`shared/friendStreak.ts`, `friend_nudges`, migration `0113`), como a
  Friend Streak do Duolingo: dias seguidos em que os dois contaram o dia, estrita (descanso de um
  encerra a dos dois). Cutucão: um por dia para um amigo que ainda não contou o dia; aparece para
  quem recebe ao abrir o app (no painel e na linha do Hoje) e, nos aparelhos com web push ligado,
  como aviso vazio (nos apps nativos não há push do servidor, então o botão de cutucar não aparece
  neles): o service worker pergunta só o tipo (`GET /api/push/notice`) e mostra um texto
  fixo, sem nome. Cada conta desliga esse aviso nos Ajustes (`users.nudge_push_off`, migration `0117`).
  Nos apps nativos ainda não há push do servidor.
- **Semana com amigos**: o XP que cada amigo fez de segunda a domingo, no fuso dele, é calculado
  na leitura da lista a partir do que está gravado (marcas, dias completos, missões, cartão e
  desafio em dupla; `worker/lib/friendWeek.ts`), então não depende de o amigo abrir o app. As
  colunas `week_xp`/`week_xp_start` da `0120` guardam só o número da própria conta. O Progresso mostra um placar só entre amigos, com
  a própria conta na lista, e o Hoje mostra até três amigos com o cutucão a um toque (ou um
  convite, do segundo dia de sequência em diante, dispensável). É o que dá uso ao XP. Não há
  placar entre estranhos nem prêmio por posição.
- **Desafio em dupla** (`shared/duoWeek.ts`, `duo_weeks`, migration `0121`): 5 dias da semana em que a
  conta e um mesmo amigo contaram o dia completam o desafio, uma vez por semana e por conta, e
  rendem 30 XP. É gravado quando uma marca entra (`recordDuoWeeks`, chamado por `setCompletion`),
  para os dois; `GET /friends/list` só lê. O XP entra na leitura da sequência. Aparece no cartão de amigos do Hoje e na semana com amigos do Progresso.
- **Sem anúncios** (decisão de 2026-11-09): a receita é o Premium. Anúncio não paga a conta com a
  base atual e custa a confiança de um app que guarda a rotina da pessoa.
- **Contas existentes:** a sequência é reconstruída do histórico, ninguém começa do zero; quem
  escondeu o progresso (`rhythm_progress_hidden`) continua com ele escondido.
