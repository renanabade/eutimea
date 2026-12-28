// Device notifications for Finance: each bill or statement to pay, at 9am on the due day, within the next 14 days.
// Same rule as the Today panel (FinanceTodayPanel): excluding what is automatic debit, goes on a card or is in
// another currency. Mounted only in the app and only with Finance.
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { isoDay } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { formatMoney } from "@/lib/money";
import { useFinanceConnection, useFinanceOverview } from "@/lib/finance";
import { publishNotices, type DeviceNotice } from "@/lib/nativeNotices";
import { monthView, shiftMonth } from "@shared/finance/month";
import { CENTAVOS } from "./presentation";

const DAYS_AHEAD = 14;

export function FinanceNotices() {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const { state } = useFinanceConnection();
  const today = useToday();
  const hoje = isoDay(today);
  const ate = isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + DAYS_AHEAD - 1, 12));
  const mes = hoje.slice(0, 7);
  const proximo = shiftMonth(mes, 1);
  const livro = (() => {
    try {
      return localStorage.getItem(`eut.finance.book:${user?.id}`);
    } catch {
      return null;
    }
  })();
  const atual = useFinanceOverview(livro, mes);
  const seguinte = useFinanceOverview(livro, proximo);
  const anterior = useFinanceOverview(livro, shiftMonth(mes, -1));
  const retrasado = useFinanceOverview(livro, shiftMonth(mes, -2));

  const notices = useMemo<DeviceNotice[] | null>(() => {
    if (!state.ready || !atual.data || !seguinte.data) return null;
    const moeda = atual.data.book.currency || user?.currency || "BRL";
    const dinheiro = (c: number) => formatMoney(c / CENTAVOS, i18n.language, moeda);
    const historico = [...(anterior.data?.transactions ?? []), ...(retrasado.data?.transactions ?? [])];
    const out: DeviceNotice[] = [];
    for (const [month, data, before] of [
      [mes, atual.data, historico],
      [proximo, seguinte.data, [...atual.data.transactions, ...(anterior.data?.transactions ?? [])]],
    ] as const) {
      const visao = monthView({
        month,
        today: hoje,
        currency: moeda,
        accounts: data.accounts,
        subscriptions: data.subscriptions,
        transactions: [...data.transactions, ...before],
      });
      for (const l of [...visao.recurring, ...visao.oneOff]) {
        if (
          l.card_id ||
          l.autopay ||
          l.foreign ||
          l.status !== "pending" ||
          l.count !== 1 ||
          !l.on ||
          l.on < hoje ||
          l.on > ate
        )
          continue;
        out.push({
          key: `bill:${l.sub.id}:${l.on}`,
          date: l.on,
          at: "09:00",
          title: l.sub.name,
          body: `${dinheiro(l.amount_cents)} · ${t("finance.today.dueToday")}`,
          path: "finance",
        });
      }
      for (const f of visao.statements) {
        if (f.paid_on || f.amount_cents <= 0 || !f.due_on || f.due_on < hoje || f.due_on > ate) continue;
        out.push({
          key: `statement:${f.card.id}:${f.due_on}`,
          date: f.due_on,
          at: "09:00",
          title: t("finance.today.statement", { card: f.card.name }),
          body: `${dinheiro(f.amount_cents)} · ${t("finance.today.dueToday")}`,
          path: "finance",
        });
      }
    }
    return out;
  }, [
    state.ready,
    atual.data,
    seguinte.data,
    anterior.data,
    retrasado.data,
    mes,
    proximo,
    hoje,
    ate,
    user?.currency,
    i18n.language,
    t,
  ]);

  useEffect(() => {
    if (user && notices) publishNotices("bills", user.id, notices);
  }, [user, notices]);
  return null;
}
