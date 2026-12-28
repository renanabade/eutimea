# eutimea — Contratos invioláveis

> Invariantes do eutimea. Não são preferências de estilo; são regras que, se quebradas,
> corrompem dado ou a experiência. Cada uma deve ter **teste de contrato**. Quem
> editar o app sem honrar isto introduz bug.

## 1. Espelho, não estado paralelo

O **Today** e o **NOW** **não inventam estado próprio**. Eles consomem as fontes e mostram o que
importa hoje. Toda fonte expõe um seletor `getItemsForDate(date)`; o Today agrega essas fatias e
renderiza as **mesmas chaves de conclusão** das páginas-fonte. Nunca cachear "done" em estado local
de componente — é o erro mais fácil de cometer no React e o mais destrutivo aqui.

## 2. Uma fonte da verdade para "feito"

Marcar a partir do Today, do calendário ou da página-fonte escreve **a mesma** `source_key` em
`completion_log`. Existe **uma** linha por (fonte, ocorrência, item). Desmarcar atualiza/remove essa
linha. Não há "done" duplicado em lugar nenhum.

## 3. Granularidade da chave de ocorrência (a decisão mais carga-pesada)

`source_key = ` `${sourceId}|${occurrenceKey}|${itemKey}`. O `occurrenceKey` depende da granularidade
da fonte, guardada em `sources.config_json.occurrence_granularity`:

| granularidade | occurrenceKey | uso | efeito |
|---|---|---|---|
| `date` | `'YYYY-MM-DD'` | dia (`list`), ciclo (`cycle`), plano (`planner`), treino (`workout`) | marca o dia específico |
| `week` | `'week-<segunda>-dow-N'` | ritmo semanal | **reset automático toda segunda** |
| `identity` | `'fixo'` / `'mod-NN'` / `itemId` | livro, item permanente | marca por item, para sempre |

Errar a granularidade quebra o reset semanal, deixa o check da semana passada vazar para a atual, ou
faz um livro "resetar" sozinho. É propriedade **testada** de cada tipo de fonte, nunca improviso.

No `cycle`, cadência automática e posição no ciclo são eixos diferentes: "a cada 2/4 semanas" conta
semanas contínuas desde a época da fonte e **não reinicia** quando o ciclo volta à semana 1. A seleção
manual pode conter várias semanas do ciclo; o número único legado continua válido.

## 4. Reset é derivado da chave — nunca destrutivo

O reset semanal acontece porque a **nova segunda gera uma chave nova** que ainda não tem linha →
renderiza desmarcado. **Nunca apagar histórico para resetar.** O histórico fica; o que muda é a chave
consultada.

## 5. Sem auto-reorganização

A renderização **recomputa a fonte** e depois consulta o estado "feito" por chave. Um item **nunca
muda de lugar** por ter sido marcado. Marcar controla a ocorrência real daquele ciclo; não reorganiza
o calendário. Vale para cycle (Casa), planner (Estudos), workout (Academia) e ritmo.

## 6. Leitura independente e compatibilidade legada

Leitura tem nome fixo e livros próprios, sem fonte de apoio. Categorias são tags múltiplas no
livro; estantes são agrupamentos opcionais com vínculos em zero ou várias Áreas. Excluir estante
não exclui livros. Acompanhamento pessoal, sessões de releitura, presença diária e finalização
são independentes: “Li hoje” não termina o livro. Hoje e Assistente usam as mesmas operações
do domínio que o acervo e a réplica offline. A sincronização mantém recibos idempotentes e
conflitos explícitos, sem segurar uma edição local enquanto espera a rede.

A `reading_list` legada mantém **duas camadas independentes** como fallback quando não existe
acompanhamento pessoal:
- **lido/feito** → `completion_log` (granularidade `identity`).
- **destaque/relendo** → `item_flags` (flag `highlight`).

Isso preserva a máquina de 3 estados das leituras: marcar lendo = destaque; riscar = limpa o
destaque; marcar de novo sobre o riscado = releitura. Nunca colapsar as duas camadas numa coluna só.

## 7. O calendário é a única fonte que escreve as próprias linhas

Só a fonte `calendar` cria/edita linhas próprias (`agenda_events` / `agenda_exceptions`). Recorrência é
**materializada em memória** a partir de `recurrence_json` (freq/interval/byDays/until/count); **nunca**
pré-gravar N ocorrências como N linhas. Exceções por ocorrência (`agenda_exceptions`) decidem
**"este dia" vs "a série inteira"** com diálogo explícito de escopo. Todas as outras fontes são espelho.

Datas e horas da Agenda continuam guardadas como **tempo de parede local** (`YYYY-MM-DD` + `HH:MM`).
Eventos legados sem `agenda_events.time_zone` permanecem flutuantes e nunca são reinterpretados.
Um evento temporizado novo carrega explicitamente o fuso IANA em que a hora foi escrita; nesse caso,
a leitura projeta o mesmo instante no fuso de cada participante, mas preserva data/hora originais para
recorrência, edição e `source_key`. Eventos de dia inteiro seguem flutuantes. A data do **Hoje**
vem do fuso IANA do dispositivo ativo; `users.time_zone` guarda apenas o último contexto detectado
para jobs com o app fechado. Nunca inferir um instante para uma linha legada.

O retorno web de OAuth do Google Calendar aceita apenas destinos internos conhecidos: Calendário
(padrão), onboarding (legado: o app leva ao Calendário) e Ajustes. O destino fica vinculado ao estado de uso único no D1 e à conta
autenticada; query params do callback nunca escolhem uma URL livre. Cancelamento e falha também
retornam ao destino validado. Ajustes não cria calendários ao abrir: criar exige ação explícita.
Os recibos nativos mantêm o contrato existente; o destino Ajustes desta reforma é somente web.

## 8. Dado do usuário nunca passa por i18n

`categories.name`, `sources.title`, `source_items.title`, `agenda_events.title`, payloads — tudo que a
pessoa digitou é **locale-agnóstico** e renderizado verbatim. Só a chrome da UI traduz. Trocar idioma
**nunca** altera dado salvo. Regra de revisão: se você escreveu `t(valorDoUsuario)`, está errado.

## 9. Multiusuário: escopo em todo query

Toda tabela de dado tem `user_id` ou chega ao dono por uma tabela-mãe (fonte, página, convite).
D1 **não tem row-level security** → o escopo é responsabilidade do código: **todo**
SELECT/UPDATE/DELETE filtra pela conta da sessão, como dona ou com acesso compartilhado explícito
(`sourceAccess` em `worker/lib/access.ts`). O `user_id` nunca vem do cliente nem do modelo.
Esquecer num endpoint vaza dado entre contas. Cobrir com teste.

## 10. Sem PUT de estado inteiro

Proibido "retornar/gravar o estado inteiro a cada escrita" (padrão que historicamente quase causou
perda de dados). Mutações são **estreitas** (uma linha/uma chave) e o cliente faz **invalidação alvo**
(TanStack Query), não re-sync global.

## 11. Boot anti-flash

Um script inline aplica **tema + color-scheme** lidos do localStorage **antes** do CSS externo carregar,
com um escudo padrão-escuro liberado após o primeiro render. Evita tanto flash claro quanto flash de
tema errado. O mesmo vale para o marcador cosmético de auth (evita o "flash" do gate).

## 12. NOW: sortear de verdade

O `picker` (NOW/Agora) sorteia **uma** atividade aleatória do pool do usuário e, no "de novo",
**re-sorteia excluindo a recém-mostrada** — nunca incrementar em sequência. É um botão de
indecisão — mostra **uma** coisa, não várias abertas.

## 13. Colaboração, cópia e propriedade não se misturam

- **Compartilhar** mantém uma fonte única e viva. O acesso sempre passa por `sourceAccess`.
- **Convidar um amigo** (`worker/routes/shareRequests.ts`, migration `0129`) cria um pedido, nunca
  acesso: amizade sozinha não abre fonte. Até o aceite o amigo vê só o nome da fonte e de quem
  convidou. O pedido vale 7 dias e só enquanto os dois são amigos e quem convidou é o dono; o amigo é
  indicado pelo id da amizade, nunca por `user_id`. Desfazer a amizade apaga os pedidos abertos e
  mantém o que já foi aceito; remover alguém da fonte apaga também o pedido dele.
- **Copiar** cria novos IDs e cifra para a conta de destino; nunca leva conclusão, histórico,
  membros ou convites. Fontes singleton continuam únicas na rotina de destino.
- **Enviar cópia** é um convite de uso único. O aceite e todos os inserts acontecem no mesmo
  `DB.batch`; falha significa zero escrita. Inserts grandes são agrupados e cargas fora da margem
  operacional falham antes de gravar.
- **Transferir propriedade** exige que o destino já seja participante e aceite. Título, itens e
  Agenda são recifrados para a nova conta; vínculos privados da conta anterior saem; o dono anterior
  vira participante e a troca fica auditada.
- **Responsável por tarefa** é uma relação opcional, nunca um placar. Só dono/participante pode ser
  escolhido; ao sair da fonte, suas atribuições somem.

Testes: `sourceCopy.test.ts`, `copyInvite.test.ts`, `sourceTransfer.test.ts` e
`itemAssignee.test.ts`.

## 14. Grade é informação da fonte, nunca Agenda paralela

- O formato canônico é `sources.config.timetable`: horários semanais pertencem à fonte que os
  explica. Uma Rotina pode ter grade; uma grade livre é uma fonte `timetable`; Estudos legado é
  adaptado de `config.classes` na leitura, sem duplicar dados.
- Só `PATCH /sources/:id/timetable-config` altera a grade genérica. Salvar o restante da Rotina
  preserva a versão atual da grade lida do D1, inclusive diante de um cliente desatualizado.
- Calendário e Hoje apenas espelham `readTimetable`. Nunca materializam horário em
  `agenda_events`, `source_items` ou `completion_log`; grade não cria presença, caixa de marcar ou
  falha.
- `label` e `detail` são texto pessoal e usam o sidecar cifrado da fonte. Estrutura (`weekday`,
  `start`, `end`, `id`, `cycle_day`) fica em `config_json`; `timetable_cycle_days` aceita 7, 14, 21 ou
  28 dias e `timetable_cycle_anchor` fixa a segunda-feira do ciclo, sem misturar semanas. Cópia e
  transferência recifram para a nova linha ou conta.

Teste: `timetableSource.test.ts`.

## 15. Tema Premium: quem autoriza é o servidor, e o direito não se ganha por uso

Até 2026-09-03 `PATCH /me { theme }` aceitava **qualquer string** — inclusive nomes de tema que
nunca existiram. Com temas pagos isso deixa de ser desleixo e vira o buraco inteiro: o paywall
seria só CSS, contornável por um `fetch` de uma linha.

- `PATCH /me { theme }` valida: tema desconhecido → **422**; tema Premium sem direito → **402**.
  O cliente desenha o cadeado; quem barra é o worker.
- Um tema em `FREE_THEMES` é aberto; para um tema Premium, as duas portas são ter linha em
  `theme_claims` ou ter a feature `themes` (`worker/lib/entitlements.ts`). A lista dos temas
  livres/pagos vive em `shared/themes.ts` — uma só, importada pelos dois lados.
- **Hidratar o usuário não concede direito.** `claimAndListThemes` semeia claim apenas de tema
  livre. Se voltar a cravar claim do tema atual, "assinei um mês e escolhi Safira" vira
  propriedade permanente — que é exatamente o que as migrations `0049` e `0076` congelaram de
  propósito, uma vez, para quem já usava Jade/Ametista ou Linho **antes** do respectivo paywall.
- Perder o plano **não apaga nada**: o boot cai para `tinta`, Ajustes explica em uma linha, e a
  escolha volta sozinha quando o direito volta.

Testes: `temasPremium.test.ts`, `themeClaims.test.ts`, `entitlements.test.ts`.

## 16. Entrada, repetição segura e cobrança

- Cadastro retorna apenas `{ verification_required: true }`, com status 201, para endereços
  novos ou existentes. Identidade só aparece após autenticação. O CAPTCHA precede a consulta
  pública; `/auth/verify/signup/resend` exige a senha e responde uniformemente.
- Criação de fonte, modelo e item aceita `request_id` UUID opcional. A identidade derivada é
  escopada por conta e operação; repetir a mesma tentativa retorna o recurso já criado.
- `/auth/native/authorize` exige sessão confirmada no navegador e gera código de cinco minutos
  com challenge SHA-256 do segredo da tentativa. `/exchange` consome o código atomicamente,
  verifica o segredo e estabelece a sessão HttpOnly. A URL de retorno é fixa. Nenhum token de
  sessão aparece em JSON, URL ou armazenamento JavaScript.
- Retorno de checkout por URL não concede acesso; só a confirmação do servidor concede. Prévia de
  tema não concede direito nem salva tema.
- Checkout e exclusão de conta compartilham uma trava por conta. A exclusão só remove os dados
  locais após confirmação da remoção do cliente Stripe, que encerra as assinaturas. Uma resposta
  perdida do checkout reaproveita a mesma tentativa; mudar de plano expira o checkout anterior.
- Métricas de produto e onboarding aceitam apenas nomes enumerados, deduplicados por conta, sem
  conteúdo pessoal. A preferência de coleta vale também no servidor, e desligá-la apaga os
  eventos. Eventos offline são descartados. São sinais emitidos pelo cliente, não prova de
  retenção, pagamento ou conversão.

## 17. A tela não espera a rede para mostrar o que o aparelho já tem

- A interface lê primeiro do aparelho: identidade lembrada pela réplica cifrada e réplicas locais.
  O `/auth/me` e o sync confirmam e corrigem em segundo plano. Um 401 fecha a sessão como antes.
- O servidor continua autorizando toda escrita, plano e acesso (§9, §15). Ler do aparelho não
  concede direito nenhum.
- Aceito: o que mudou em outro aparelho pode aparecer desatualizado por um instante, até o sync
  responder. Proibido: "Carregando…" esperando rede quando há dado local, e dado pessoal guardado
  em claro no aparelho para acelerar a abertura (cache local é cifrado como as réplicas).
- As réplicas compartilham uma única checagem de dono da sessão (`src/lib/sessionOwner.ts`), que
  um login ou logout invalida pelo `sessionEpoch`.

## 18. Prioridades do dia são pessoais, poucas e não concluem nada

- Até 3 por conta e dia local (`shared/todayPriorities.ts`, `today_priorities`, migration `0116`),
  escolhidas entre o que o Hoje já mostra. Guardam só a `source_key`, nunca texto.
- Escolher não conclui. Marcar a linha de uma prioridade conclui pela operação comum
  (`src/lib/completion.ts`), igual ao resto do Hoje.
- São de quem escolheu: num quadro compartilhado, a prioridade de uma conta não aparece para a outra.
  O Worker aceita só chaves de fontes que a sessão acessa (`sourceAccess`).
- Offline: a escolha vale na hora pela cópia local da conta e sobe quando houver rede. Entre aparelhos
  vence a mais nova (`client_updated_at`); uma escolha antiga que chega depois não desfaz a nova.
- Item apagado ou que saiu do Hoje some das prioridades sem erro; no dia seguinte a lista começa vazia.

## 19. O treino feito não muda quando a ficha muda

- Concluir a sessão (em qualquer tela) passa por `src/features/workout/useConcludeSession.ts`: a marca
  vai pela operação comum de conclusão e, na primeira conclusão do dia, cada exercício da ficha
  ganha a flag `sheet` na sua chave do dia (`loadKey`), com nome, séries e repetições.
- O resumo daquele dia lê essa foto (`executedSheet`). Editar, reordenar ou apagar exercícios depois
  não reescreve o que foi feito. Desmarcar não apaga a foto.
- Dias concluídos antes desta regra não têm foto e seguem lidos da ficha atual. Nada é reescrito.

## 20. Imagem do Caderno é privada, fora do documento e cifrada

- O corpo da página guarda só `[[image:ID]]` (`src/features/writing/richtext.ts`). Nenhum blob, data
  URL ou endereço externo vira imagem do Caderno; colar `![](https://…)` continua sendo texto.
- A imagem mora em `note_images` + `note_image_chunks` (migration `0118`), em pedaços de até 48 KB de
  base64, cada um cifrado com a DEK da conta dona da página (contexto
  `note_image_chunks/<id>/chunk:<n>`). Sem R2.
- Subir e ver exigem acesso à página (`noteAccess`, dono ou membro do galho); a identidade vem da
  sessão. A resposta sai com `Cache-Control: private`, `nosniff` e CSP `sandbox`.
- O aparelho reduz antes de subir (1600 px, WebP/JPEG, sem EXIF), até 1,2 MB por imagem; teto de
  100 MB por conta dona. Apagar a página apaga as imagens; a exclusão da conta também.
- A exportação lista cada imagem com o endereço de download, sem os bytes no JSON.
- Imagem removida do texto continua guardada até a página ser apagada (limpeza de órfãs: pendente).

