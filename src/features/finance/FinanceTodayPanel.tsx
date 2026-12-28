// Bills of the day on Today: what is due today or already overdue in the month, with "Paguei" right there. "Paguei"
// opens the usual value, editable (variable bill); Enter confirms. What was paid today stays in the list as "Paga
// ✓", with Desfazer, until the end of the day. Loaded on demand and only for those who have Finance; disappears
// when there is nothing to pay.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { isoDay } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { amountInputError, centsToAmountInput, formatMoney, parseAmountInput } from "@/lib/money";
import { useFinanceConnection, useFinanceOverview, useUpdateAccount, useUpdateSubscription } from "@/lib/finance";
import { monthView, shiftMonth } from "@shared/finance/month";
import { chargePaidPatch, statementPatch } from "@shared/finance/operations";
import { CENTAVOS } from "./presentation";
import styles from "./financeToday.module.css";

interface Item {
  id: string;
  name: string;
  amount_cents: number;
  late: boolean;
  /** Paid today: stays in the list, with Desfazer. */
  paidToday: boolean;
  pay: (amount_cents: number) => void;
  undo: () => void;
}

export function FinanceTodayPanel() {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const { state } = useFinanceConnection();
  const hoje = isoDay(useToday());
  const mes = hoje.slice(0, 7);
  // Same book the Finance screen left open.
  const livro = (() => {
    try {
      return localStorage.getItem(`eut.finance.book:${user?.id}`);
    } catch {
      return null;
    }
  })();
  const atual = useFinanceOverview(livro, mes);
  const anterior = useFinanceOverview(livro, shiftMonth(mes, -1));
  const retrasado = useFinanceOverview(livro, shiftMonth(mes, -2));
  const pagarCobranca = useUpdateSubscription();
  const pagarFatura = useUpdateAccount();

  const dados = state.ready ? atual.data : undefined;
  const moeda = dados?.book.currency || user?.currency || "BRL";
  const itens = useMemo<Item[]>(() => {
    if (!dados) return [];
    const visao = monthView({
      month: mes,
      today: hoje,
      currency: moeda,
      accounts: dados.accounts,
      subscriptions: dados.subscriptions,
      transactions: [
        ...dados.transactions,
        ...(anterior.data?.transactions ?? []),
        ...(retrasado.data?.transactions ?? []),
      ],
    });
    const pagaHoje = (l: (typeof visao.recurring)[number]) =>
      l.status === "paid" &&
      (l.sub.paid_charges ?? []).some((p) => p.charge_on.slice(0, 7) === mes && p.paid_on === hoje);
    const cobrancas = [...visao.recurring, ...visao.oneOff]
      .filter(
        (l) =>
          !l.card_id &&
          !l.autopay &&
          !l.foreign &&
          (pagaHoje(l) || l.status === "overdue" || (l.status === "pending" && l.count === 1 && l.on === hoje)),
      )
      .map((l): Item => ({
        id: l.sub.id,
        name: l.sub.name,
        amount_cents: l.amount_cents,
        late: l.status === "overdue",
        paidToday: pagaHoje(l),
        pay: (valor) => pagarCobranca.mutate({ id: l.sub.id, ...chargePaidPatch(l.sub, mes, l.on, hoje, true, valor) }),
        undo: () => pagarCobranca.mutate({ id: l.sub.id, ...chargePaidPatch(l.sub, mes, l.on, hoje, false) }),
      }));
    const faturas = visao.statements
      .filter((f) => f.amount_cents > 0 && !!f.due_on && (f.paid_on === hoje || (!f.paid_on && f.due_on <= hoje)))
      .map((f): Item => ({
        id: f.card.id,
        name: t("finance.today.statement", { card: f.card.name }),
        amount_cents: f.amount_cents,
        late: !f.paid_on && f.due_on! < hoje,
        paidToday: f.paid_on === hoje,
        pay: (valor) =>
          pagarFatura.mutate({
            id: f.card.id,
            ...statementPatch(f.card, mes, {
              paid_on: hoje,
              ...(valor !== f.amount_cents ? { amount_cents: valor } : {}),
            }),
          }),
        undo: () => pagarFatura.mutate({ id: f.card.id, ...statementPatch(f.card, mes, { paid_on: null }) }),
      }));
    return [...faturas, ...cobrancas];
  }, [dados, anterior.data, retrasado.data, mes, hoje, moeda, t, pagarCobranca, pagarFatura]);

  if (itens.length === 0) return null;
  const dinheiro = (c: number) => formatMoney(c / CENTAVOS, i18n.language, moeda);

  return (
    <section className={styles.panel} aria-labelledby="finance-today-title">
      <header className={styles.head}>
        <h2 id="finance-today-title">{t("finance.today.title")}</h2>
        <Link to="/finance" className={styles.open}>
          {t("finance.title")}
        </Link>
      </header>
      <ul className={styles.list}>
        {itens.map((item) => (
          <Row key={item.id} item={item} moeda={moeda} dinheiro={dinheiro} />
        ))}
      </ul>
    </section>
  );
}

function Row({ item, moeda, dinheiro }: { item: Item; moeda: string; dinheiro: (cents: number) => string }) {
  const { t, i18n } = useTranslation();
  const [valor, setValor] = useState<string | null>(null);
  const erro = valor !== null && !!amountInputError(valor, i18n.language, moeda);
  const confirmar = () => {
    if (valor === null || erro) return;
    item.pay(Math.round(parseAmountInput(valor, i18n.language, moeda) * CENTAVOS));
    setValor(null);
  };
  return (
    <li className={styles.row} data-paid={item.paidToday ? "1" : "0"}>
      <span className={styles.name}>
        <strong>{item.name}</strong>
        <small data-late={item.late ? "1" : "0"}>
          {dinheiro(item.amount_cents)} ·{" "}
          {item.paidToday ? t("finance.today.paid") : item.late ? t("finance.today.late") : t("finance.today.dueToday")}
        </small>
      </span>
      {item.paidToday ? (
        <button
          type="button"
          className={styles.pay}
          onClick={item.undo}
          aria-label={`${t("finance.today.undo")}: ${item.name}`}
        >
          {t("finance.today.undo")}
        </button>
      ) : valor === null ? (
        <button
          type="button"
          className={styles.pay}
          onClick={() => setValor(centsToAmountInput(item.amount_cents, i18n.language, moeda))}
          aria-label={`${t("finance.pay.mark")}: ${item.name}`}
        >
          {t("finance.pay.mark")}
        </button>
      ) : (
        <form
          className={styles.confirm}
          onSubmit={(event) => {
            event.preventDefault();
            confirmar();
          }}
        >
          <input
            autoFocus
            inputMode="decimal"
            className={styles.amount}
            value={valor}
            aria-invalid={erro || undefined}
            aria-label={`${t("finance.today.amount")}: ${item.name}`}
            onChange={(event) => setValor(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setValor(null);
            }}
          />
          <button type="submit" className={styles.pay} disabled={erro}>
            {t("finance.today.confirm")}
          </button>
        </form>
      )}
    </li>
  );
}
