import { MuteToggle } from "@/components/MuteToggle";
import { muteKey } from "@shared/notificationMutes";
import { isNativeApp } from "@/lib/native";
import { useCreateSubscription, useUpdateSubscription, useDeleteSubscription, useCreateAccount } from "@/lib/finance";
import type { Subscription, Account, Book } from "@shared/finance/contracts";
import {
  dayInMonth,
  firstMonth,
  installmentAmounts,
  monthsBetween,
  primeiraCobrancaMensal,
  type RecurringLine,
} from "@shared/finance/month";
import { cashAccountCreate, cashAccountId, chargePaidPatch } from "@shared/finance/operations";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { amountInputError, centsToAmountInput, parseAmountInput } from "@/lib/money";
import { type FinanceCategory, type Currency, type FinancePeriod, FINANCE_CATEGORIES } from "@shared/finance/contracts";
import { CENTAVOS, rotuloMes } from "./presentation";
import { Modal, CampoValor, Campo } from "./FinanceForm";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { FinanceSaveError } from "./FinanceSyncStatus";
import styles from "./finance.module.css";

const AUTOPAY = "__autopay";

/** Recorrente (semana, mês, ano) ou conta de uma vez só. No cartão, entra na fatura dele; em débito
 *  automático, se paga sozinha na data; nos demais casos a pessoa marca como paga no mês. Pagar não
 *  muda a data guardada. Com `linha`, mostra o mês aberto para registrar o valor que veio. */
export function DialogoCobranca({
  sub,
  linha,
  periodoInicial,
  contas,
  livro,
  mes,
  hoje,
  onClose,
  onSalvo,
}: {
  sub: Subscription | null;
  linha?: RecurringLine;
  periodoInicial?: FinancePeriod;
  contas: Account[];
  livro: Book;
  mes: string;
  hoje: string;
  onClose: () => void;
  onSalvo?: (data: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const criar = useCreateSubscription();
  const atualizar = useUpdateSubscription();
  const apagar = useDeleteSubscription();
  const criarConta = useCreateAccount();

  const cartoes = contas.filter((a) => a.kind === "card" && (!a.archived || a.id === sub?.account_id));
  const moedaSub = sub?.currency || livro.currency;
  const vinculo = !sub?.account_id ? "" : cartoes.some((c) => c.id === sub.account_id) ? sub.account_id : AUTOPAY;
  const [nome, setNome] = useState(sub?.name ?? "");
  // Compra parcelada mostra e edita o total; a parcela é derivada dele ao salvar.
  const parcelada = sub?.total_cents != null;
  const [valor, setValor] = useState(
    sub ? centsToAmountInput(sub.total_cents ?? sub.amount_cents, i18n.language, moedaSub) : "",
  );
  const [periodo, setPeriodo] = useState<FinancePeriod>(sub?.period ?? periodoInicial ?? "monthly");
  const [dia, setDia] = useState(sub?.next_charge ? String(Number(sub.next_charge.slice(8, 10))) : "");
  const [data, setData] = useState(sub?.next_charge ?? "");
  const [cobraEm, setCobraEm] = useState(vinculo);
  const [fim, setFim] = useState(sub?.ends_on?.slice(0, 7) ?? "");
  const [categoria, setCategoria] = useState<FinanceCategory | "">((sub?.category as FinanceCategory | null) ?? "");
  const [nota, setNota] = useState(sub?.note ?? "");
  const [valorDoMes, setValorDoMes] = useState(
    linha ? centsToAmountInput(linha.amount_cents, i18n.language, moedaSub) : "",
  );
  const [salvandoConta, setSalvandoConta] = useState(false);

  const mensal = periodo === "monthly";
  const unica = periodo === "one_time";
  const diaNumero = Number(dia);
  const diaValido = dia === "" || (Number.isInteger(diaNumero) && diaNumero >= 1 && diaNumero <= 31);
  const salvando = criar.isPending || atualizar.isPending || salvandoConta;
  const podeSalvar =
    nome.trim().length > 0 &&
    !amountInputError(valor, i18n.language, moedaSub) &&
    diaValido &&
    (!unica || !!data) &&
    !salvando;
  // O registro do mês só existe para quem paga à mão: cartão segue a fatura, débito se paga sozinho.
  const pagaNoMes = !!sub && !!linha && !linha.card_id && !linha.autopay;

  const contaDebito = async (): Promise<string> => {
    const existente = cashAccountId(contas, livro.id);
    if (existente) return existente;
    setSalvandoConta(true);
    try {
      return (await criarConta.mutateAsync(cashAccountCreate(livro.id, i18n.language))).id;
    } finally {
      setSalvandoConta(false);
    }
  };

  const salvar = async () => {
    if (!podeSalvar) return;
    // Mensal guarda só o dia, ancorado no mês em que a cobrança já existe (nunca no mês que está
    // aberto na tela: isso a apagaria dos meses anteriores).
    const ancora = sub?.next_charge?.slice(0, 7) ?? (sub ? firstMonth(sub) : mes);
    const next_charge = mensal ? (dia ? primeiraCobrancaMensal(ancora, diaNumero, hoje, !sub) : null) : data || null;
    const account_id =
      cobraEm === AUTOPAY ? (vinculo === AUTOPAY ? sub!.account_id : await contaDebito()) : cobraEm || null;
    const digitado = Math.round(parseAmountInput(valor, i18n.language, moedaSub) * CENTAVOS);
    const ends_on = unica || !fim ? null : dayInMonth(fim, next_charge ? Number(next_charge.slice(8, 10)) : 28);
    // Parcelada continua parcelada enquanto tiver fim mensal; o total se divide de novo pelas parcelas.
    const parcelas = parcelada && mensal && ends_on ? monthsBetween(next_charge?.slice(0, 7) ?? ancora, fim) + 1 : 0;
    const corpo = {
      name: nome.trim(),
      amount_cents: parcelas > 0 ? installmentAmounts(digitado, parcelas).each : digitado,
      ...(parcelada ? { total_cents: parcelas > 0 ? digitado : null } : {}),
      currency: moedaSub as Currency,
      period: periodo,
      charge_kind: unica
        ? ("bill" as const)
        : sub?.charge_kind === "bill"
          ? ("bill" as const)
          : ("subscription" as const),
      next_charge,
      ends_on,
      account_id,
      category: categoria || null,
      note: nota.trim() || null,
    };
    const feito = {
      onSuccess: () => {
        onSalvo?.(next_charge);
        onClose();
      },
    };
    if (sub) atualizar.mutate({ id: sub.id, ...corpo }, feito);
    else criar.mutate({ book_id: livro.id, ...corpo }, feito);
  };

  const registrarMes = (pago: boolean) => {
    if (!sub || !linha) return;
    const valorMes = Math.round(parseAmountInput(valorDoMes, i18n.language, moedaSub) * CENTAVOS);
    atualizar.mutate(
      { id: sub.id, ...chargePaidPatch(sub, mes, linha.on, hoje, pago, pago ? valorMes : undefined) },
      { onSuccess: onClose },
    );
  };

  const titulo = sub
    ? unica
      ? t("finance.chargeEditor.editBill")
      : t("finance.chargeEditor.editRecurring")
    : unica
      ? t("finance.chargeEditor.newBill")
      : t("finance.chargeEditor.newRecurring");

  return (
    <Modal
      titulo={titulo}
      sub={unica ? t("finance.chargeEditor.billHint") : t("finance.chargeEditor.recurringHint")}
      onClose={onClose}
      acoes={
        <>
          {sub && (
            <ConfirmDelete
              wrapClassName={styles.deleteAction}
              label={t("finance.delete")}
              triggerLabel={t("finance.delete")}
              question={t("finance.confirmDelete")}
              confirmLabel={t("finance.deleteYes")}
              onConfirm={() => apagar.mutate(sub.id, { onSuccess: onClose })}
            />
          )}
          {sub && !unica && (
            <button
              type="button"
              className={styles.cancel}
              onClick={() => atualizar.mutate({ id: sub.id, active: !sub.active }, { onSuccess: onClose })}
            >
              {sub.active ? t("finance.chargeEditor.pause") : t("finance.chargeEditor.resume")}
            </button>
          )}
          <button type="button" className={styles.cancel} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className={styles.save}
            disabled={!podeSalvar}
            onClick={() => {
              void salvar();
            }}
          >
            {salvando ? t("common.loading") : t("common.save")}
          </button>
        </>
      }
    >
      {pagaNoMes && (
        <section className={styles.monthBlock} aria-label={rotuloMes(mes, i18n.language)}>
          <Campo cheio rotulo={t("finance.chargeEditor.monthValue", { month: rotuloMes(mes, i18n.language) })}>
            <CampoValor
              moeda={moedaSub}
              valor={valorDoMes}
              onChange={setValorDoMes}
              rotulo={t("finance.chargeEditor.monthValue", { month: rotuloMes(mes, i18n.language) })}
            />
          </Campo>
          <div className={styles.monthBlockActions}>
            {linha!.status === "paid" ? (
              <button
                type="button"
                className={styles.cancel}
                disabled={atualizar.isPending}
                onClick={() => registrarMes(false)}
              >
                {t("finance.pay.undo")}
              </button>
            ) : null}
            <button
              type="button"
              className={styles.save}
              disabled={atualizar.isPending}
              onClick={() => registrarMes(true)}
            >
              {linha!.status === "paid" ? t("finance.chargeEditor.updatePaid") : t("finance.chargeEditor.markPaid")}
            </button>
          </div>
          <p className={styles.fieldHint}>{t("finance.chargeEditor.monthValueHint")}</p>
        </section>
      )}
      {pagaNoMes ? (
        <Campo cheio rotulo={t("finance.chargeEditor.usualValue")}>
          <CampoValor
            moeda={moedaSub}
            valor={valor}
            onChange={setValor}
            rotulo={t("finance.chargeEditor.usualValue")}
          />
        </Campo>
      ) : (
        <CampoValor
          moeda={moedaSub}
          valor={valor}
          onChange={setValor}
          rotulo={
            parcelada
              ? t("finance.spendEditor.installmentValue")
              : sub && !unica
                ? t("finance.chargeEditor.usualValue")
                : undefined
          }
        />
      )}
      <div className={styles.form}>
        <Campo cheio rotulo={t("finance.field.name")}>
          <input
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            autoFocus={!pagaNoMes}
            maxLength={120}
            placeholder={
              unica ? t("finance.chargeEditor.billPlaceholder") : t("finance.chargeEditor.recurringPlaceholder")
            }
          />
        </Campo>
        <Campo rotulo={t("finance.chargeEditor.repeat")}>
          <select value={periodo} onChange={(e) => setPeriodo(e.target.value as FinancePeriod)}>
            <option value="monthly">{t("finance.chargeEditor.repeat.monthly")}</option>
            <option value="weekly">{t("finance.chargeEditor.repeat.weekly")}</option>
            <option value="annual">{t("finance.chargeEditor.repeat.annual")}</option>
            <option value="one_time">{t("finance.chargeEditor.repeat.one_time")}</option>
          </select>
        </Campo>
        {mensal ? (
          <Campo rotulo={t("finance.chargeEditor.day")}>
            <input
              value={dia}
              onChange={(e) => setDia(e.target.value.replace(/\D/g, "").slice(0, 2))}
              inputMode="numeric"
              placeholder={t("finance.chargeEditor.dayPlaceholder")}
              aria-invalid={!diaValido}
            />
          </Campo>
        ) : (
          <Campo
            rotulo={
              unica
                ? t("finance.chargeEditor.dueDate")
                : periodo === "weekly"
                  ? t("finance.chargeEditor.firstDate")
                  : t("finance.chargeEditor.date")
            }
          >
            <input type="date" value={data} onChange={(e) => setData(e.target.value)} required={unica} />
          </Campo>
        )}
        {/* A conta avisa às 9h do vencimento; silenciar vale para a série inteira (#73). */}
        {sub && isNativeApp() && <MuteToggle itemKey={muteKey("bill", sub.id)} label={t("notifications.muteBill")} />}
        <Campo rotulo={t("finance.chargeEditor.where")}>
          <select value={cobraEm} onChange={(e) => setCobraEm(e.target.value)}>
            <option value="">{t("finance.chargeEditor.offCard")}</option>
            <option value={AUTOPAY}>{t("finance.chargeEditor.autopay")}</option>
            {cartoes.map((c) => (
              <option key={c.id} value={c.id}>
                {t("finance.onCard", { card: c.name })}
              </option>
            ))}
          </select>
        </Campo>
        <Campo rotulo={t("finance.tx.field.category")}>
          <select value={categoria} onChange={(e) => setCategoria(e.target.value as FinanceCategory | "")}>
            <option value="">{t("finance.cat.uncategorized")}</option>
            {FINANCE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`finance.cat.${c}`)}
              </option>
            ))}
          </select>
        </Campo>
        {!unica && (
          <Campo rotulo={t("finance.chargeEditor.endsOn")}>
            <input type="month" value={fim} min={mes} onChange={(e) => setFim(e.target.value)} />
          </Campo>
        )}
        <Campo cheio rotulo={t("finance.field.note")}>
          <input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={400} />
        </Campo>
      </div>
      <p className={styles.callout}>
        {cobraEm === AUTOPAY
          ? t("finance.chargeEditor.autopayHint")
          : cobraEm
            ? t("finance.chargeEditor.cardHint")
            : t("finance.chargeEditor.offCardHint")}
      </p>
      {!salvando && <FinanceSaveError error={criar.error ?? atualizar.error ?? criarConta.error} />}
      {!apagar.isPending && <FinanceSaveError error={apagar.error} action="delete" />}
    </Modal>
  );
}
