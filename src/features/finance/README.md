# Finance on the web

Finance is organized by month: how much goes out, how much is already paid and how much is left. It requires no bank
account or balance. `shared/finance/month.ts` builds the month; `shared/finance/operations.ts` decides what to save when
you add an expense, mark a charge as paid or change a card statement. The screen, Today and the Assistant use both; do not
copy these rules into a component or adapter.

- Recurring charges (week, month, year) appear in every month from the first one, with or without a day, until `ends_on`.
  The list shows all active ones; those that do not charge in the month are under "In other months". Paying records the
  month's `paid_charges` with the amount that came (variable bill); the date does not move.
- Charge: a card `account_id` goes into the statement; one from an account that is not a card is direct debit, paid by itself on
  the date; `null` is marked by the person. Another currency appears but stays out of the totals.
- A statement belongs to the month in which it is due. Without a closing day, it is estimated as one week before the due date;
  no purchase falls into a statement after its due date. The card's `statements` stores the informed amount and the payment
  date; paying does not reduce the statement.
- Installments on a card become a monthly charge on the card with `ends_on` at the last installment.
- An expense or income without a card goes to the implicit account (`cashAccountCreate`), created once, because
  `finance_transactions.account_id` is mandatory. Old accounts, balances and transfers remain stored and exportable but do not
  appear on the screen.
- A past month without records is neutral ("not marked"), outside "left to pay".

`FinancePage.tsx` coordinates book, month and dialogs; it reads the open month and the two before it, because a statement period
can start earlier. `FinanceLists` draws cards, recurring charges and expenses. Editors: `TransactionEditor` (expense, installments
and income), `SubscriptionEditor` (recurring charge or bill due, with the open month's record), `AccountEditor` (card and statement)
and `BookEditor`. The book picker appears only when there is more than one. `FinanceTodayPanel` shows in Today what is due today or
late, loaded on demand and only for people who have the feature. `FinanceForm` holds the accessible dialog shell, in a portal above the
navigation. Formatting and category colors are in `presentation.ts`.

`finance.module.css` is private to this folder; the Today panel has `financeToday.module.css`. Use `styles.name` instead of global
classes. Theme and materials come from the app's tokens; `eut-type-page-title` is the public typography contract used in the title. The
route loads the feature on demand.

Data: `src/lib/finance.ts` connects React Query to the local database. Saving confirms the durable queue; `FinanceSyncStatus` reports
the upload to the server separately. Server and assistant operations are in `worker/finance`.

`local/` stores encrypted documents and queue and projects the queries. `runtime.ts` coordinates opening, sync and events between tabs
and the assistant; `session.ts` takes care of identity, sign-out and offline reopening. `FinanceRecovery` reviews differences and exports a
recovery file; decisions preserve the earlier intent. The legacy balance/statement uses the same function as the server. Do not reset the
database or the queue when you find an old cursor or a missing key.

An old cursor triggers a snapshot and receipts automatically: `pages.ts` validates the read, and `store.ts` installs documents, the
reconciled queue and the cursor in one transaction. An operation without a receipt keeps its ID and base. Do not prune receipts; they are
needed to recognize an effect whose response was lost.

Free preview: without Premium, the server accepts and returns only entries of the current month in the account's time zone, in a single book
(`preview_limit`, 422, for the queue to review). Pull and snapshot carry `scope` ("full" or "month:YYYY-MM"); the checkpoint stores the scope and,
when it changes, `store.ts` rebuilds the replica from the snapshot. The screen uses `state.scope` to show the limit when leaving the month.

To check: `npm exec -- vitest run tests/financeMonth.test.ts tests/assistantFinance.test.ts tests/financeSync.test.ts`.
