// Coordinates book, month and editors. The month comes from shared/finance/month: recurring charges, statements and
// expenses.
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useUIStore } from "@/lib/store";
import { isoDay } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { useState, useEffect, useMemo } from "react";
import {
  useFinanceOverview,
  useFinanceConnection,
  useUpdateSubscription,
  useUpdateAccount,
  useBookBudgets,
} from "@/lib/finance";
import type { Book, Transaction, Account, Subscription, FinancePeriod } from "@shared/finance/contracts";
import { monthView, shiftMonth, type CardStatement, type RecurringLine } from "@shared/finance/month";
import { chargePaidPatch, statementPatch } from "@shared/finance/operations";
import { FinanceLocalError } from "./local/store";
import { FinanceSyncStatus } from "./FinanceSyncStatus";
import { FinanceRecovery, FinanceRecoveryExport } from "./FinanceRecovery";
import { FinanceApresentacao } from "./FinancePresentation";
import { formatMoney } from "@/lib/money";
import { CENTAVOS, rotuloMes, COR_CATEGORIA } from "./presentation";
import { MenuLivros, MenuAdicionar } from "./FinanceMenus";
import { ListaCartoes, ListaRecorrentes, ListaGastos } from "./FinanceLists";
import { DialogoGasto } from "./TransactionEditor";
import { DialogoCobranca } from "./SubscriptionEditor";
import { DialogoCartao, DialogoFatura } from "./AccountEditor";
import { DialogoLivro } from "./BookEditor";
import styles from "./finance.module.css";
import { budgetLines } from "@shared/finance/budget";
import { DialogoOrcamento } from "./BudgetEditor";

export function FinancePage() {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const { runtime, state } = useFinanceConnection();
  const openAssistant = useUIStore((s) => s.openAssistant);
  const hoje = isoDay(useToday());
  const bookKey = `${CHAVE_LIVRO}:${user?.id}`;

  const [livroId, setLivroId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(bookKey);
    } catch {
      return null;
    }
  });
  const [mes, setMes] = useState(() => hoje.slice(0, 7));

  const overview = useFinanceOverview(livroId, mes);
  // The statement period may start up to two months before the due date.
  const anterior = useFinanceOverview(livroId, shiftMonth(mes, -1));
  const retrasado = useFinanceOverview(livroId, shiftMonth(mes, -2));
  const bloqueado = !state.ready && state.error === "premium_required";
  // Free preview (shared/premium/limits.ts): the replica only has the current month. Leaving it is the limit.
  const mesPrevia = state.scope?.startsWith("month:") ? state.scope.slice(6) : null;
  const [noLimite, setNoLimite] = useState(false);
  const irParaMes = (alvo: string) => {
    if (mesPrevia && alvo !== mesPrevia) {
      setNoLimite(true);
      return;
    }
    setNoLimite(false);
    setMes(alvo);
  };
  // The replica became a preview with another month open (plan ended, month rollover): goes back to the preview's.
  useEffect(() => {
    if (mesPrevia && mes !== mesPrevia) setMes(mesPrevia);
  }, [mesPrevia, mes]);
  const [recovery, setRecovery] = useState<"review" | "export" | null>(null);

  // The stored book may have been deleted in another tab/device: the server returns 404 and the screen goes back to
  // the default by itself, instead of staying in an error only F5 fixes.
  useEffect(() => {
    if (overview.error instanceof FinanceLocalError && overview.error.code === "not_found" && livroId) {
      setLivroId(null);
      try {
        localStorage.removeItem(bookKey);
      } catch {
        /* private mode */
      }
    }
  }, [overview.error, livroId, bookKey]);

  const dados = state.ready ? overview.data : undefined;
  const moeda = dados?.book.currency || user?.currency || "BRL";
  const contas = useMemo(() => dados?.accounts ?? [], [dados]);
  const assinaturas = useMemo(() => dados?.subscriptions ?? [], [dados]);
  const transacoes = useMemo(
    () => [
      ...(dados?.transactions ?? []),
      ...(anterior.data?.transactions ?? []),
      ...(retrasado.data?.transactions ?? []),
    ],
    [dados, anterior.data, retrasado.data],
  );
  const visao = useMemo(
    () =>
      monthView({
        month: mes,
        today: hoje,
        currency: moeda,
        accounts: contas,
        subscriptions: assinaturas,
        transactions: transacoes,
      }),
    [mes, hoje, moeda, contas, assinaturas, transacoes],
  );
  const atualizarAssinatura = useUpdateSubscription();
  const atualizarConta = useUpdateAccount();

  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [orcando, setOrcando] = useState(false);
  const orcamentoLivro = useBookBudgets(dados?.book.id);
  // Saving something from another month must not look like it vanished: says where it went, with a shortcut there.
  const [salvoEm, setSalvoEm] = useState<string | null>(null);
  useEffect(() => {
    if (!salvoEm) return;
    const timer = window.setTimeout(() => setSalvoEm(null), 8000);
    return () => window.clearTimeout(timer);
  }, [salvoEm]);
  const avisarSalvo = (data: string | null) => {
    const alvo = data?.slice(0, 7);
    setSalvoEm(alvo && alvo !== mes ? alvo : null);
  };

  const status = (
    <FinanceSyncStatus
      state={{
        ...state,
        syncing: state.syncing || state.opening,
        error: state.error ?? (overview.error instanceof FinanceLocalError ? overview.error.code : null),
      }}
      onRetry={() => {
        void runtime?.retry();
      }}
      onReview={() => setRecovery("review")}
      onLogin={() => window.location.assign("/login?returnTo=/finance&reauth=1")}
      onExport={() => setRecovery("export")}
    />
  );
  const recoveryDialog =
    runtime && recovery === "review" ? (
      <FinanceRecovery runtime={runtime} onClose={() => setRecovery(null)} />
    ) : runtime && recovery === "export" ? (
      <FinanceRecoveryExport runtime={runtime} onClose={() => setRecovery(null)} />
    ) : null;

  if (bloqueado) {
    return <FinanceApresentacao onSubscribe={() => openAssistant("upgrade")} />;
  }

  if (!dados)
    return (
      <section className={`${styles.page} eut-finance-page`}>
        <div className={styles.wrap}>
          <h1 className={styles.title}>{t("finance.title")}</h1>
          {status}
        </div>
        {recoveryDialog}
      </section>
    );

  const livro = dados.book;
  const orcamento = budgetLines(visao.byCategory, orcamentoLivro.data ?? {});
  const dinheiro = (centavos: number) => formatMoney(centavos / CENTAVOS, i18n.language, moeda);
  const nomeLivro = (b: Book) => b.name || t("finance.book.default");
  const arquivados = contas.filter(
    (a) => a.kind === "card" && a.archived && !visao.statements.some((f) => f.card.id === a.id),
  );
  // Card purchases appear here by date; their value counts in the statement they fall in.
  const gastosDoMes = transacoes
    .filter(
      (tx) =>
        tx.occurred_on.startsWith(`${mes}-`) &&
        tx.kind !== "transfer" &&
        !(tx.subscription_id && assinaturas.some((s) => s.id === tx.subscription_id)),
    )
    .sort((a, b) => (a.occurred_on < b.occurred_on ? 1 : a.occurred_on > b.occurred_on ? -1 : 0));

  const trocarLivro = (id: string | null) => {
    setLivroId(id);
    try {
      if (id) localStorage.setItem(bookKey, id);
      else localStorage.removeItem(bookKey);
    } catch {
      /* private mode */
    }
  };
  const marcarCobranca = (linha: RecurringLine) => {
    const pago = linha.status !== "paid";
    atualizarAssinatura.mutate({ id: linha.sub.id, ...chargePaidPatch(linha.sub, mes, linha.on, hoje, pago) });
  };
  const marcarFatura = (fatura: CardStatement) => {
    atualizarConta.mutate({
      id: fatura.card.id,
      ...statementPatch(fatura.card, mes, { paid_on: fatura.paid_on ? null : hoje }),
    });
  };
  const novaCobranca = (periodo: FinancePeriod) => setDialogo({ tipo: "cobranca", sub: null, periodo });

  return (
    <section className={`${styles.page} eut-finance-page`}>
      <div className={styles.wrap}>
        <header className={styles.header}>
          <div>
            <p className={styles.kicker}>{t("finance.kicker")}</p>
            <h1 className={`${styles.title} eut-type-page-title`}>{t("finance.title")}</h1>
            <p className={styles.subtitle}>{t("finance.subtitle")}</p>
          </div>
          <div className={styles.actions}>
            {dados.books.length > 1 && (
              <MenuLivros
                livros={dados.books}
                atual={livro}
                rotulo={nomeLivro}
                resumo={moeda}
                onEscolher={trocarLivro}
                onNovo={() => setDialogo({ tipo: "livro", livro: null })}
                onEditar={() => setDialogo({ tipo: "livro", livro })}
              />
            )}
            <MenuAdicionar
              onGasto={() => setDialogo({ tipo: "gasto", tx: null })}
              onRecorrente={() => novaCobranca("monthly")}
              onConta={() => novaCobranca("one_time")}
              onCartao={() => setDialogo({ tipo: "cartao", cartao: null })}
              onEntrada={() => setDialogo({ tipo: "gasto", tx: null, entrada: true })}
            />
          </div>
        </header>

        {status}
        <p className={styles.savedNotice} role="status" aria-live="polite">
          {salvoEm && (
            <>
              {t("finance.savedIn", { month: rotuloMes(salvoEm, i18n.language) })}{" "}
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => {
                  irParaMes(salvoEm);
                  setSalvoEm(null);
                }}
              >
                {t("finance.savedGo")}
              </button>
            </>
          )}
        </p>

        <div className={styles.monthBar}>
          <div className={styles.monthNav}>
            <button
              type="button"
              className={styles.iconButton}
              aria-label={t("finance.month.prev")}
              onClick={() => irParaMes(shiftMonth(mes, -1))}
            >
              ‹
            </button>
            <span className={styles.monthLabel}>{rotuloMes(mes, i18n.language)}</span>
            <button
              type="button"
              className={styles.iconButton}
              aria-label={t("finance.month.next")}
              onClick={() => irParaMes(shiftMonth(mes, 1))}
            >
              ›
            </button>
            {mes !== hoje.slice(0, 7) && (
              <button type="button" className={styles.tiny} onClick={() => irParaMes(hoje.slice(0, 7))}>
                {t("finance.month.current")}
              </button>
            )}
          </div>
        </div>
        {mesPrevia && noLimite && (
          <div className={styles.previewLimit} role="status">
            <div>
              <strong>{t("finance.preview.limitTitle")}</strong>
              <p>{t("finance.preview.limitBody")}</p>
            </div>
            <button type="button" className="eut-btn-solid" onClick={() => openAssistant("upgrade")}>
              {t("finance.preview.action")}
            </button>
          </div>
        )}

        <section className={styles.summary} aria-label={t("finance.stats.label")}>
          <article className={`${styles.card} ${styles.balance}`}>
            <span className={styles.label}>{t("finance.total.out")}</span>
            <strong>{dinheiro(visao.total_cents)}</strong>
            <p>
              {visao.income_cents > 0
                ? t("finance.total.leftover", {
                    income: dinheiro(visao.income_cents),
                    left: dinheiro(visao.income_cents - visao.total_cents),
                  })
                : t("finance.total.outHint")}
            </p>
          </article>
          <article className={styles.card}>
            <span className={styles.label}>{t("finance.total.paid")}</span>
            <strong>{dinheiro(visao.paid_cents)}</strong>
            <p>{t("finance.total.paidHint")}</p>
          </article>
          {visao.tense === "past" ? (
            <article className={styles.card}>
              <span className={styles.label}>{t("finance.total.unrecorded")}</span>
              <strong>{dinheiro(visao.unrecorded_cents)}</strong>
              <p>{t("finance.total.unrecordedHint")}</p>
            </article>
          ) : (
            <article className={styles.card}>
              <span className={styles.label}>{t("finance.total.due")}</span>
              <strong>{dinheiro(visao.due_cents)}</strong>
              <p>{t("finance.total.dueHint")}</p>
            </article>
          )}
        </section>

        <div className={styles.workspace}>
          <div className={styles.main}>
            <article className={`${styles.panel} ${styles.cardsPanel}`}>
              <div className={styles.miniHeader}>
                <div>
                  <strong>{t("finance.cards.title")}</strong>
                  <span>{t("finance.cards.hint")}</span>
                </div>
                <button
                  type="button"
                  className={styles.tiny}
                  onClick={() => setDialogo({ tipo: "cartao", cartao: null })}
                >
                  {t("finance.cards.add")}
                </button>
              </div>
              <ListaCartoes
                faturas={visao.statements}
                arquivados={arquivados}
                moeda={moeda}
                onAbrir={(fatura) => setDialogo({ tipo: "fatura", cartaoId: fatura.card.id })}
                onPagar={marcarFatura}
                onAbrirCartao={(cartao) => setDialogo({ tipo: "cartao", cartao })}
              />
            </article>

            <article className={`${styles.panel} ${styles.recurringPanel}`}>
              <div className={styles.miniHeader}>
                <div>
                  <strong>{t("finance.recurring.title")}</strong>
                  <span>
                    {visao.recurring_monthly_cents > 0
                      ? t("finance.recurring.perMonth", { amount: dinheiro(visao.recurring_monthly_cents) })
                      : t("finance.recurring.hint")}
                  </span>
                </div>
                <button type="button" className={styles.tiny} onClick={() => novaCobranca("monthly")}>
                  {t("finance.recurring.add")}
                </button>
              </div>
              <ListaRecorrentes
                linhas={visao.recurring}
                foraDoMes={visao.upcoming}
                pausadas={assinaturas.filter(
                  (s) => !s.active && s.period !== "one_time" && !visao.recurring.some((l) => l.sub.id === s.id),
                )}
                contas={contas}
                moeda={moeda}
                mes={mes}
                onAbrir={(linha) => setDialogo({ tipo: "cobranca", sub: linha.sub, linha })}
                onAbrirSub={(sub) => setDialogo({ tipo: "cobranca", sub })}
                onPagar={marcarCobranca}
              />
            </article>
          </div>

          <div className={styles.side}>
            <article className={`${styles.panel} ${styles.spendingPanel}`}>
              <div className={styles.miniHeader}>
                <div>
                  <strong>{t("finance.spending.title")}</strong>
                  <span>{t("finance.spending.hint")}</span>
                </div>
                <button type="button" className={styles.tiny} onClick={() => setDialogo({ tipo: "gasto", tx: null })}>
                  {t("finance.spending.add")}
                </button>
              </div>
              <ListaGastos
                contasAVencer={visao.oneOff}
                gastos={gastosDoMes}
                contas={contas}
                moeda={moeda}
                mes={mes}
                hoje={hoje}
                onAbrirGasto={(tx) => setDialogo({ tipo: "gasto", tx })}
                onAbrirConta={(linha) => setDialogo({ tipo: "cobranca", sub: linha.sub, linha })}
                onPagar={marcarCobranca}
              />
            </article>

            <article className={`${styles.panel} ${styles.spend}`}>
              <div className={styles.spendHeader}>
                <strong>{t("finance.spend.title")}</strong>
                <span>{t("finance.spend.hintMonth")}</span>
              </div>
              {/* Budget: categories with a limit come first, with how much is left or over. */}
              {orcamento.map((linha) => (
                <div className={styles.budgetRow} key={`b-${linha.category}`}>
                  <span className={styles.barLabel}>{t(`finance.cat.${linha.category}`)}</span>
                  <span
                    className={`${styles.barTrack} ${styles.budgetTrack}`}
                    role="img"
                    aria-label={t("finance.budget.of", { spent: dinheiro(linha.spent), limit: dinheiro(linha.limit) })}
                  >
                    <i
                      style={{
                        width: `${Math.round(linha.share * 100)}%`,
                        ["--c" as string]: `var(--eut-fin-c${COR_CATEGORIA[linha.category] ?? "2"})`,
                      }}
                    />
                  </span>
                  <span className={`${styles.barAmount} ${styles.budgetAmount}`}>
                    {t("finance.budget.of", { spent: dinheiro(linha.spent), limit: dinheiro(linha.limit) })}
                    <small className={styles.budgetLeft} data-over={linha.over > 0 ? "1" : "0"}>
                      {linha.over > 0
                        ? t("finance.budget.over", { amount: dinheiro(linha.over) })
                        : t("finance.budget.left", { amount: dinheiro(linha.left) })}
                    </small>
                  </span>
                </div>
              ))}
              {visao.byCategory.length === 0 && orcamento.length === 0 ? (
                <p className={styles.quiet}>{t("finance.spend.empty")}</p>
              ) : (
                visao.byCategory
                  .filter((f) => !orcamento.some((linha) => linha.category === f.category))
                  .map((f) => (
                    <div className={styles.barRow} key={f.category}>
                      <span className={styles.barLabel}>{t(`finance.cat.${f.category}`)}</span>
                      <span className={styles.barTrack}>
                        <i
                          style={{
                            width: `${Math.round(f.share * 100)}%`,
                            ["--c" as string]: `var(--eut-fin-c${COR_CATEGORIA[f.category] ?? "2"})`,
                          }}
                        />
                      </span>
                      <span className={styles.barAmount}>{dinheiro(f.cents)}</span>
                    </div>
                  ))
              )}
              {livro && (
                <button type="button" className={styles.budgetEdit} onClick={() => setOrcando(true)}>
                  {orcamento.length ? t("finance.budget.edit") : t("finance.budget.start")}
                </button>
              )}
            </article>
          </div>
        </div>
      </div>

      {recoveryDialog}
      {orcando && livro && (
        <DialogoOrcamento livro={livro} atuais={orcamentoLivro.data ?? {}} onClose={() => setOrcando(false)} />
      )}

      {dialogo?.tipo === "gasto" && (
        <DialogoGasto
          tx={dialogo.tx}
          entrada={dialogo.entrada}
          cartaoInicial={dialogo.cartaoId}
          contas={contas}
          livro={livro}
          hoje={mes === hoje.slice(0, 7) ? hoje : `${mes}-01`}
          mesPrevia={mesPrevia}
          onUpgrade={() => openAssistant("upgrade")}
          onClose={() => setDialogo(null)}
          onSalvo={avisarSalvo}
        />
      )}
      {dialogo?.tipo === "cobranca" && (
        <DialogoCobranca
          sub={dialogo.sub}
          linha={dialogo.linha}
          periodoInicial={dialogo.periodo}
          contas={contas}
          livro={livro}
          mes={mes}
          hoje={hoje}
          onClose={() => setDialogo(null)}
          onSalvo={avisarSalvo}
        />
      )}
      {dialogo?.tipo === "cartao" && (
        <DialogoCartao cartao={dialogo.cartao} livro={livro} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "fatura" &&
        (() => {
          const fatura = visao.statements.find((f) => f.card.id === dialogo.cartaoId);
          if (!fatura) return null;
          return (
            <DialogoFatura
              fatura={fatura}
              moeda={moeda}
              hoje={hoje}
              onClose={() => setDialogo(null)}
              onEditarCartao={() => setDialogo({ tipo: "cartao", cartao: fatura.card })}
              onNovoGasto={() => setDialogo({ tipo: "gasto", tx: null, cartaoId: fatura.card.id })}
              onAbrirGasto={(tx) => setDialogo({ tipo: "gasto", tx })}
              onAbrirCobranca={(sub) => setDialogo({ tipo: "cobranca", sub })}
            />
          );
        })()}
      {dialogo?.tipo === "livro" && (
        <DialogoLivro
          livro={dialogo.livro}
          podeApagar={dados.books.length > 1}
          onClose={() => setDialogo(null)}
          onApagou={() => {
            trocarLivro(null);
            setDialogo(null);
          }}
          onCriou={(b) => {
            trocarLivro(b.id);
            setDialogo(null);
          }}
        />
      )}
    </section>
  );
}

type Dialogo =
  | null
  | { tipo: "gasto"; tx: Transaction | null; cartaoId?: string; entrada?: boolean }
  | { tipo: "cobranca"; sub: Subscription | null; periodo?: FinancePeriod; linha?: RecurringLine }
  | { tipo: "cartao"; cartao: Account | null }
  | { tipo: "fatura"; cartaoId: string }
  | { tipo: "livro"; livro: Book | null };

const CHAVE_LIVRO = "eut.finance.book";
