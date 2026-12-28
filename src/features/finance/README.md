# Finanças no web

O Financeiro é organizado pelo mês: quanto sai, quanto já foi pago e quanto falta. Não exige conta
bancária nem saldo. `shared/finance/month.ts` monta o mês; `shared/finance/operations.ts` decide o
que gravar ao lançar gasto, marcar cobrança paga e mexer na fatura. Tela, Hoje e Assistente usam os
dois; não copiar essas regras para um componente ou adaptador.

- Recorrentes (semana, mês, ano) aparecem em todo mês desde o primeiro, com ou sem dia, até
  `ends_on`. A lista mostra todas as ativas; as que não cobram no mês ficam em "Em outros meses".
  Pagar registra `paid_charges` do mês com o valor que veio (conta variável); a data não anda.
- Cobrança: `account_id` de cartão entra na fatura; de conta que não é cartão é débito automático,
  paga sozinha na data; `null` a pessoa marca. Outra moeda aparece, mas fica fora das somas.
- Fatura pertence ao mês em que vence. Sem dia de fechamento, estima uma semana antes do
  vencimento; nenhuma compra cai numa fatura depois do vencimento dela. `statements` do cartão
  guarda valor informado e data do pagamento; pagar não diminui a fatura.
- Parcelado no cartão vira cobrança mensal no cartão com `ends_on` na última parcela.
- Gasto ou entrada sem cartão vai para a conta implícita (`cashAccountCreate`), criada uma vez,
  porque `finance_transactions.account_id` é obrigatório. Contas, saldos e transferências antigos
  continuam guardados e exportáveis, mas não aparecem na tela.
- Mês passado sem registro fica neutro ("não marcado"), fora de "falta pagar".

`FinancePage.tsx` coordena livro, mês e diálogos; lê o mês aberto e os dois anteriores, porque o
período de uma fatura pode começar antes. `FinanceLists` desenha cartões, recorrentes e gastos.
Editores: `TransactionEditor` (gasto, parcelas e entrada), `SubscriptionEditor` (recorrente ou conta
a vencer, com o registro do mês aberto), `AccountEditor` (cartão e fatura) e `BookEditor`. O seletor
de livros só aparece com mais de um. `FinanceTodayPanel` mostra no Hoje o que vence hoje ou atrasou,
carregado sob demanda e só para quem tem o recurso. `FinanceForm` mantém a casca de diálogo
acessível, em portal acima da navegação. Formatação e cores de categoria ficam em `presentation.ts`.

`finance.module.css` é privado desta pasta; o painel do Hoje tem `financeToday.module.css`. Use `styles.nome` em vez de classes globais. Tema e materiais vêm dos tokens do app; `eut-type-page-title` é o contrato público de tipografia usado no título. A rota carrega a feature sob demanda.

Dados: `src/lib/finance.ts` liga React Query à base local. Salvar confirma a fila durável; `FinanceSyncStatus` informa o envio ao servidor separadamente. Operações do servidor e da assistente estão em `worker/finance`.

`local/` guarda documentos/fila cifrados e projeta as consultas. `runtime.ts` coordena abertura, sincronização e eventos entre abas/assistente; `session.ts` cuida da identidade, saída e reabertura offline. `FinanceRecovery` revisa diferenças e exporta recuperação; decisões preservam a intenção anterior. O saldo/fatura legado usa a mesma função do servidor. Não resetar o banco/fila ao encontrar cursor antigo ou chave ausente.

Cursor antigo aciona snapshot/recibos automaticamente: `pages.ts` valida a leitura e `store.ts` instala documentos, fila reconciliada e cursor numa transação. Operação sem recibo mantém seu ID/base. Não podar os recibos; são necessários para reconhecer um efeito cuja resposta se perdeu.

Prévia gratuita (#90 A7): sem Premium, o servidor aceita e entrega só lançamentos do mês corrente
no fuso da conta, num livro só (`preview_limit`, 422, para a fila revisar). Pull e snapshot trazem
`scope` ("full" ou "month:YYYY-MM"); o checkpoint guarda o escopo e, quando ele muda, `store.ts`
refaz a réplica pelo snapshot. A tela usa `state.scope` para mostrar o limite ao sair do mês.

Verificação: `npm exec -- vitest run tests/financeMonth.test.ts tests/assistantFinance.test.ts tests/financeSync.test.ts`.
