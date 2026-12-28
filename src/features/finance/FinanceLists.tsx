import type { Transaction, Account, Subscription } from "@shared/finance/contracts";
import {
  statementMonthFor,
  type CardStatement,
  type RecurringLine,
  type UpcomingRecurring,
} from "@shared/finance/month";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { COR_CATEGORIA, CENTAVOS, formatarDia, rotuloDia, rotuloMesCurto } from "./presentation";
import { formatMoney } from "@/lib/money";
import styles from "./finance.module.css";

/** Month payment button. Paid stays tappable to undo a wrong tap. */
function BotaoPagar({ pago, rotulo, onClick }: { pago: boolean; rotulo: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={styles.payToggle}
      data-paid={pago ? "1" : "0"}
      aria-pressed={pago}
      aria-label={`${pago ? t("finance.pay.undo") : t("finance.pay.mark")}: ${rotulo}`}
      onClick={onClick}
    >
      {pago ? (
        <>
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            aria-hidden="true"
          >
            <path d="M5 12.5l4.2 4.2L19 7" />
          </svg>
          {t("finance.pay.done")}
        </>
      ) : (
        t("finance.pay.mark")
      )}
    </button>
  );
}

export function ListaCartoes({
  faturas,
  arquivados,
  moeda,
  onAbrir,
  onPagar,
  onAbrirCartao,
}: {
  faturas: CardStatement[];
  arquivados: Account[];
  moeda: string;
  onAbrir: (f: CardStatement) => void;
  onPagar: (f: CardStatement) => void;
  onAbrirCartao: (a: Account) => void;
}) {
  const { t, i18n } = useTranslation();
  const [verArquivados, setVerArquivados] = useState(false);
  if (faturas.length === 0 && arquivados.length === 0)
    return <p className={styles.quiet}>{t("finance.cards.empty")}</p>;
  const dinheiro = (c: number) => formatMoney(c / CENTAVOS, i18n.language, moeda);

  return (
    <div className={styles.assets}>
      {faturas.map((f) => {
        // Nothing recorded or entered: ask for the value instead of claiming a zeroed statement.
        const semValor = f.amount_cents === 0 && f.informed_cents === null && !f.paid_on;
        const detalhe = [
          f.due_on ? t("finance.statement.due", { date: formatarDia(f.due_on, i18n.language) }) : null,
          semValor
            ? null
            : f.informed_cents !== null
              ? t("finance.statement.informed")
              : t("finance.statement.items", { count: f.lines.length }),
        ]
          .filter(Boolean)
          .join(" · ");
        const status = f.paid_on ? "paid" : f.unrecorded ? "unrecorded" : "pending";
        return (
          <div className={styles.chargeRow} key={f.card.id}>
            <button type="button" className={styles.chargeMain} onClick={() => onAbrir(f)}>
              <span
                className={styles.dot}
                style={{ ["--c" as string]: `var(--eut-fin-c${f.card.color ?? "5"})` }}
                aria-hidden="true"
              />
              <span className={styles.assetName}>
                <strong>{f.card.name}</strong>
                <small>{detalhe}</small>
                {f.limit_share !== null && (
                  <span className={styles.usage} aria-hidden="true">
                    <i
                      style={{
                        width: `${Math.round(f.limit_share * 100)}%`,
                        ["--c" as string]: `var(--eut-fin-c${f.card.color ?? "5"})`,
                      }}
                    />
                  </span>
                )}
              </span>
              <span className={styles.assetAmount}>
                {semValor ? (
                  <span className={styles.askValue}>{t("finance.statement.askValue")}</span>
                ) : (
                  dinheiro(f.amount_cents)
                )}
                {!semValor && (
                  <small data-status={status}>
                    {f.paid_on
                      ? t("finance.statement.paid", { date: formatarDia(f.paid_on, i18n.language) })
                      : f.unrecorded
                        ? t("finance.charge.status.unrecorded")
                        : t("finance.statement.open")}
                  </small>
                )}
              </span>
            </button>
            {!semValor && <BotaoPagar pago={!!f.paid_on} rotulo={f.card.name} onClick={() => onPagar(f)} />}
          </div>
        );
      })}
      {arquivados.length > 0 && (
        <>
          <button
            type="button"
            className={styles.disclosure}
            aria-expanded={verArquivados}
            onClick={() => setVerArquivados((v) => !v)}
          >
            {t("finance.cards.archived", { count: arquivados.length })}
          </button>
          {verArquivados &&
            arquivados.map((a) => (
              <button
                type="button"
                className={styles.assetRow}
                data-inactive="1"
                key={a.id}
                onClick={() => onAbrirCartao(a)}
              >
                <span className={styles.assetName}>
                  <strong>{a.name}</strong>
                </span>
              </button>
            ))}
        </>
      )}
    </div>
  );
}

function LinhaCobranca({
  linha,
  contas,
  moeda,
  mes,
  onAbrir,
  onPagar,
}: {
  linha: RecurringLine;
  contas: Account[];
  moeda: string;
  mes: string;
  onAbrir: (l: RecurringLine) => void;
  onPagar: (l: RecurringLine) => void;
}) {
  const { t, i18n } = useTranslation();
  const s = linha.sub;
  const cartao = linha.card_id ? contas.find((a) => a.id === linha.card_id) : undefined;
  const valor = formatMoney(linha.amount_cents / CENTAVOS, i18n.language, s.currency || moeda);
  // A charge on the card after closing goes into the next statement; the row says which.
  const faturaDe = cartao && linha.on ? statementMonthFor(cartao, linha.on) : null;
  const periodo = linha.installment
    ? t("finance.installment", { index: linha.installment.index, total: linha.installment.total })
    : s.period === "one_time"
      ? null
      : linha.count > 1
        ? t("finance.weeklyTimes", { count: linha.count })
        : t(`finance.period.${s.period}`);
  const status = linha.foreign
    ? t("finance.charge.foreign", { currency: s.currency })
    : linha.card_id
      ? faturaDe && faturaDe !== mes
        ? t("finance.charge.onStatement", { month: rotuloMesCurto(faturaDe, i18n.language) })
        : t("finance.charge.status.on_card")
      : linha.autopay
        ? t(linha.status === "paid" ? "finance.charge.status.autopaid" : "finance.charge.status.scheduled")
        : ["overdue", "partial", "unrecorded"].includes(linha.status)
          ? t(`finance.charge.status.${linha.status}`)
          : null;
  return (
    <div className={styles.chargeRow}>
      <button type="button" className={styles.chargeMain} onClick={() => onAbrir(linha)}>
        <span
          className={styles.dot}
          style={{ ["--c" as string]: `var(--eut-fin-c${COR_CATEGORIA[s.category ?? "uncategorized"] ?? "5"})` }}
          aria-hidden="true"
        />
        <span className={styles.assetName}>
          <strong>{s.name}</strong>
          <small>
            {[valor, periodo, cartao ? t("finance.onCard", { card: cartao.name }) : null].filter(Boolean).join(" · ")}
          </small>
        </span>
        <span className={styles.assetAmount}>
          {linha.on ? formatarDia(linha.on, i18n.language) : t("finance.noDay")}
          {status && <small data-status={linha.foreign ? "foreign" : linha.status}>{status}</small>}
        </span>
      </button>
      {!linha.card_id && !linha.autopay && (
        <BotaoPagar pago={linha.status === "paid"} rotulo={s.name} onClick={() => onPagar(linha)} />
      )}
    </div>
  );
}

export function ListaRecorrentes({
  linhas,
  foraDoMes,
  pausadas,
  contas,
  moeda,
  mes,
  onAbrir,
  onAbrirSub,
  onPagar,
}: {
  linhas: RecurringLine[];
  foraDoMes: UpcomingRecurring[];
  pausadas: Subscription[];
  contas: Account[];
  moeda: string;
  mes: string;
  onAbrir: (l: RecurringLine) => void;
  onAbrirSub: (s: Subscription) => void;
  onPagar: (l: RecurringLine) => void;
}) {
  const { t, i18n } = useTranslation();
  const [verPausadas, setVerPausadas] = useState(false);
  if (linhas.length === 0 && foraDoMes.length === 0 && pausadas.length === 0)
    return <p className={styles.quiet}>{t("finance.recurring.empty")}</p>;

  return (
    <div className={styles.assets}>
      {linhas.map((l) => (
        <LinhaCobranca
          key={l.sub.id}
          linha={l}
          contas={contas}
          moeda={moeda}
          mes={mes}
          onAbrir={onAbrir}
          onPagar={onPagar}
        />
      ))}
      {linhas.length === 0 && <p className={styles.quiet}>{t("finance.recurring.noneThisMonth")}</p>}
      {foraDoMes.length > 0 && <p className={styles.groupLabel}>{t("finance.recurring.otherMonths")}</p>}
      {foraDoMes.map((u) => (
        <button type="button" className={styles.assetRow} key={u.sub.id} onClick={() => onAbrirSub(u.sub)}>
          <span className={styles.assetName}>
            <strong>{u.sub.name}</strong>
            <small>{`${formatMoney(u.sub.amount_cents / CENTAVOS, i18n.language, u.sub.currency || moeda)} · ${t(`finance.period.${u.sub.period}`)}`}</small>
          </span>
          <span className={styles.assetAmount}>
            <small>
              {u.next_month
                ? t("finance.recurring.nextIn", { month: rotuloMesCurto(u.next_month, i18n.language) })
                : t("finance.recurring.ended")}
            </small>
          </span>
        </button>
      ))}
      {pausadas.length > 0 && (
        <>
          <button
            type="button"
            className={styles.disclosure}
            aria-expanded={verPausadas}
            onClick={() => setVerPausadas((v) => !v)}
          >
            {t("finance.recurring.paused", { count: pausadas.length })}
          </button>
          {verPausadas &&
            pausadas.map((s) => (
              <button
                type="button"
                className={styles.assetRow}
                data-inactive="1"
                key={s.id}
                onClick={() => onAbrirSub(s)}
              >
                <span className={styles.assetName}>
                  <strong>{s.name}</strong>
                  <small>{`${formatMoney(s.amount_cents / CENTAVOS, i18n.language, s.currency || moeda)} · ${t(`finance.period.${s.period}`)}`}</small>
                </span>
              </button>
            ))}
        </>
      )}
    </div>
  );
}

export function ListaGastos({
  contasAVencer,
  gastos,
  contas,
  moeda,
  mes,
  hoje,
  onAbrirGasto,
  onAbrirConta,
  onPagar,
}: {
  contasAVencer: RecurringLine[];
  gastos: Transaction[];
  contas: Account[];
  moeda: string;
  mes: string;
  hoje: string;
  onAbrirGasto: (tx: Transaction) => void;
  onAbrirConta: (l: RecurringLine) => void;
  onPagar: (l: RecurringLine) => void;
}) {
  const { t, i18n } = useTranslation();
  if (contasAVencer.length === 0 && gastos.length === 0) {
    return <p className={styles.quiet}>{t("finance.spending.empty")}</p>;
  }
  const cartaoDe = (id: string) => contas.find((a) => a.id === id && a.kind === "card");

  return (
    <div className={styles.assets}>
      {contasAVencer.map((l) => (
        <LinhaCobranca
          key={l.sub.id}
          linha={l}
          contas={contas}
          moeda={moeda}
          mes={mes}
          onAbrir={onAbrirConta}
          onPagar={onPagar}
        />
      ))}
      {gastos.map((tx) => {
        const cartao = cartaoDe(tx.account_id);
        const fatura = cartao ? statementMonthFor(cartao, tx.occurred_on) : null;
        return (
          <button type="button" className={styles.transactionRow} key={tx.id} onClick={() => onAbrirGasto(tx)}>
            <span
              className={styles.transactionMark}
              style={{ ["--c" as string]: `var(--eut-fin-c${COR_CATEGORIA[tx.category ?? "uncategorized"] ?? "2"})` }}
              aria-hidden="true"
            />
            <span className={styles.transactionName}>
              <strong>
                {tx.party ||
                  t(tx.kind === "income" ? "finance.income.untitled" : `finance.cat.${tx.category ?? "uncategorized"}`)}
              </strong>
              <small>
                {[
                  rotuloDia(tx.occurred_on, hoje, i18n.language, t),
                  cartao ? t("finance.onCard", { card: cartao.name }) : null,
                  // The purchase counts in the statement it falls in, which may be next month's.
                  cartao && fatura && fatura !== mes
                    ? t("finance.charge.onStatement", { month: rotuloMesCurto(fatura, i18n.language) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            <span className={styles.transactionAmount} data-kind={tx.kind}>
              {tx.kind === "income" ? "+ " : ""}
              {formatMoney(tx.amount_cents / CENTAVOS, i18n.language, moeda)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
