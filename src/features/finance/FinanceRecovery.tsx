import { saveDownload } from "@/lib/download";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { FinanceSyncDocument, FinanceSyncResource } from "@shared/finance/sync";
import { formatMoney } from "@/lib/money";
import type { FinanceRuntime } from "./local/runtime";
import {
  canRecoverFinanceOperation,
  exportFinanceLocalCiphertext,
  type FinanceRecoveryReview,
  type FinanceRecoveryBackup,
  type FinanceCiphertextBackup,
} from "./local/recovery";
import { financeDeviceId } from "./local/session";
import { FinanceLocalError } from "./local/transport";
import { Modal } from "./FinanceForm";
import { financeErrorMessage } from "./FinanceSyncStatus";
import controls from "./finance.module.css";
import styles from "./financeSync.module.css";

type Props = { runtime: FinanceRuntime; onClose: () => void };
type Field = [label: string, value: string];

function recoveryFields(
  doc: FinanceSyncDocument,
  documents: FinanceSyncDocument[],
  t: TFunction,
  locale: string,
): Field[] {
  if (doc.deleted) return [];
  const empty = t("finance.recovery.notSet");
  const find = (resource: FinanceSyncResource, id: string | null) =>
    documents.find((item) => item.resource === resource && item.id === id && !item.deleted);
  const name = (resource: FinanceSyncResource, id: string | null): string => {
    if (!id) return empty;
    const item = find(resource, id);
    if (!item || item.deleted || item.resource === "transaction") return t("finance.recovery.itemUnavailable");
    return item.data.name || (item.resource === "book" ? t("finance.book.default") : empty);
  };
  const bookId = doc.resource === "book" ? doc.id : doc.data.book_id;
  const book = find("book", bookId);
  const currency =
    doc.resource === "book" || doc.resource === "subscription"
      ? doc.data.currency
      : book?.resource === "book" && !book.deleted
        ? book.data.currency
        : null;
  const money = (value: number | null): string => {
    if (value === null) return empty;
    if (currency) {
      try {
        return formatMoney(value / 100, locale, currency);
      } catch {
        /* Missing/invalid currency must not become an invented currency. */
      }
    }
    return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100)} (${t("finance.recovery.currencyUnavailable")})`;
  };
  const date = (value: string | null) =>
    value ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(`${value}T12:00:00`)) : empty;
  const bookField: Field = ["finance.recovery.book", name("book", bookId)];
  switch (doc.resource) {
    case "book":
      return [
        ["finance.book.name", doc.data.name || t("finance.book.default")],
        ["finance.book.currency", doc.data.currency],
      ];
    case "account": {
      const data = doc.data;
      const fields: Field[] = [
        ["finance.acc.field.name", data.name],
        bookField,
        ["finance.recovery.kind", t(`finance.acc.kind.${data.kind}`)],
        ["finance.acc.field.institution", data.institution || empty],
        ["finance.recovery.openingBalance", money(data.opening_cents)],
        ["finance.recovery.status", t(data.archived ? "finance.acc.archived" : "finance.recovery.active")],
        ["finance.acc.field.color", data.color ? t("finance.recovery.color", { number: data.color }) : empty],
      ];
      if (data.kind === "card")
        fields.push(
          ["finance.acc.field.last4", data.last4 || empty],
          ["finance.acc.field.limit", money(data.limit_cents)],
          ["finance.acc.field.closing", data.closing_day?.toString() ?? empty],
          ["finance.acc.field.due", data.due_day?.toString() ?? empty],
          ["finance.acc.field.payFrom", name("account", data.pay_from_id)],
        );
      return fields;
    }
    case "transaction": {
      const data = doc.data;
      return [
        bookField,
        ["finance.recovery.kind", t(`finance.tx.type.${data.kind}`)],
        ["finance.recovery.amount", money(data.amount_cents)],
        ["finance.tx.field.date", date(data.occurred_on)],
        ["finance.tx.field.from", name("account", data.account_id)],
        ...(data.kind === "transfer" ? [["finance.tx.field.to", name("account", data.dest_account_id)] as Field] : []),
        ["finance.tx.field.party", data.party || empty],
        ["finance.tx.field.category", data.category ? t(`finance.cat.${data.category}`) : empty],
        ["finance.tx.field.note", data.note || empty],
        ["finance.tx.repeat", t(`finance.tx.repeat.${data.repeat_period ?? "none"}`)],
        ["finance.field.next", date(data.repeat_next)],
        ["finance.add.sub", name("subscription", data.subscription_id)],
      ];
    }
    case "subscription": {
      const data = doc.data;
      return [
        ["finance.field.name", data.name],
        bookField,
        ["finance.recovery.amount", money(data.amount_cents)],
        ["finance.charge.type", t(`finance.charge.type.${data.charge_kind ?? "subscription"}`)],
        ["finance.field.period", t(`finance.period.${data.period}`)],
        ["finance.field.next", date(data.next_charge)],
        ["finance.field.charges", name("account", data.account_id)],
        ["finance.field.card", data.card_label || empty],
        ["finance.tx.field.category", data.category ? t(`finance.cat.${data.category}`) : empty],
        ["finance.field.note", data.note || empty],
        ["finance.recovery.status", t(data.active ? "finance.recovery.active" : "finance.recovery.inactive")],
      ];
    }
  }
}

const identityFields = new Set([
  "finance.book.name",
  "finance.acc.field.name",
  "finance.field.name",
  "finance.tx.field.party",
  "finance.tx.field.date",
  "finance.recovery.book",
  "finance.tx.field.from",
  "finance.tx.field.to",
  "finance.field.charges",
]);
const nameFields = new Set([
  "finance.book.name",
  "finance.acc.field.name",
  "finance.field.name",
  "finance.tx.field.party",
]);

function RecoveryVersion({
  title,
  document,
  fields,
}: {
  title: string;
  document: FinanceSyncDocument | null;
  fields: Field[];
}) {
  const { t } = useTranslation();
  return (
    <section className={styles.version}>
      <h3>{title}</h3>
      {!document || document.deleted ? (
        <p>{t(document?.deleted ? "finance.recovery.deleted" : "finance.recovery.missing")}</p>
      ) : (
        <dl>
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt>{t(label)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function RecoveryComparison({
  review,
  documents,
}: {
  review: FinanceRecoveryReview;
  documents: FinanceSyncDocument[];
}) {
  const { t, i18n } = useTranslation();
  const fields = (doc: FinanceSyncDocument | null) =>
    new Map(doc ? recoveryFields(doc, [doc, ...documents], t, i18n.language) : []);
  const intended = fields(review.intended),
    current = fields(review.canonical);
  const labels = [...new Set([...intended.keys(), ...current.keys()])];
  const changed = labels.filter((label) => intended.get(label) !== current.get(label));
  const common = [...intended].filter(
    ([label, value]) =>
      identityFields.has(label) && value === current.get(label) && value !== t("finance.recovery.notSet"),
  );
  const name = common.find(([label]) => nameFields.has(label));
  const details = common.filter(([label]) => label !== name?.[0]);
  const differentFields = (version: Map<string, string>): Field[] =>
    changed.map((label) => [label, version.get(label) ?? t("finance.recovery.notSet")]);
  const equal =
    !changed.length && review.intended && !review.intended.deleted && review.canonical && !review.canonical.deleted;
  return (
    <>
      {common.length > 0 && (
        <div className={styles.recoveryIdentity}>
          {name && (
            <p>
              <strong>{name[1]}</strong>
            </p>
          )}
          {details.length > 0 && (
            <dl>
              {details.map(([label, value]) => (
                <div key={label}>
                  <dt>{t(label)}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      {equal ? (
        <p className={styles.recoveryNotes}>{t("finance.recovery.equal")}</p>
      ) : (
        <div className={styles.recoveryVersions}>
          <RecoveryVersion
            title={t("finance.recovery.intended")}
            document={review.intended}
            fields={differentFields(intended)}
          />
          <RecoveryVersion
            title={t("finance.recovery.current")}
            document={review.canonical}
            fields={differentFields(current)}
          />
        </div>
      )}
    </>
  );
}

type RecoveryBackup = FinanceRecoveryBackup | FinanceCiphertextBackup;

async function prepareFinanceRecovery(runtime: FinanceRuntime): Promise<RecoveryBackup> {
  try {
    return await (await runtime.store()).exportBackup();
  } catch {
    return exportFinanceLocalCiphertext({ userId: runtime.user.id, deviceId: await financeDeviceId() });
  }
}

async function downloadBackup(backup: RecoveryBackup): Promise<void> {
  await saveDownload(
    new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
    `eutimea-finance-recovery-${new Date().toISOString().slice(0, 10)}.json`,
  );
}

export function FinanceRecoveryExport({ runtime, onClose }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(true);
  const [backup, setBackup] = useState<RecoveryBackup | null>(null);
  const [error, setError] = useState<unknown>(null);
  const downloading = useRef(false);
  const generation = useRef(0);
  const prepare = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true);
    setBackup(null);
    setError(null);
    try {
      const next = await prepareFinanceRecovery(runtime);
      if (current === generation.current) setBackup(next);
    } catch (failure) {
      if (current === generation.current) setError(failure);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [runtime]);
  useEffect(() => {
    void prepare();
    return () => {
      generation.current++;
    };
  }, [prepare]);
  const download = async () => {
    if (downloading.current || !backup) return;
    downloading.current = true;
    setBusy(true);
    setError(null);
    try {
      await downloadBackup(backup);
      onClose();
    } catch (failure) {
      setError(failure);
    } finally {
      downloading.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal
      titulo={t("finance.recovery.exportTitle")}
      onClose={onClose}
      acoes={
        <>
          <button type="button" className={controls.cancel} onClick={onClose}>
            {t("common.cancel")}
          </button>
          {error != null && (
            <button type="button" className={controls.cancel} disabled={busy} onClick={() => void prepare()}>
              {t("finance.sync.retry")}
            </button>
          )}
          <button type="button" className={controls.save} disabled={busy || !backup} onClick={() => void download()}>
            {t(busy ? "common.loading" : "finance.sync.export")}
          </button>
        </>
      }
    >
      <div className={styles.recoveryNotes}>
        {busy && <p role="status">{t("common.loading")}</p>}
        {backup && (
          <p>
            {t(
              backup.format === "eutimea-finance-ciphertext-v1"
                ? "finance.recovery.exportEncrypted"
                : "finance.recovery.exportPrivacy",
            )}
          </p>
        )}
        <p>{t("finance.recovery.exportPurpose")}</p>
      </div>
      {error != null && (
        <p role="alert" className={styles.saveError}>
          {financeErrorMessage(error, t)}
        </p>
      )}
    </Modal>
  );
}

export function FinanceRecovery({ runtime, onClose }: Props) {
  const { t } = useTranslation();
  const connection = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const [review, setReview] = useState<FinanceRecoveryReview | null>(null);
  const [documents, setDocuments] = useState<FinanceSyncDocument[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const generation = useRef(0);
  const resolving = useRef(false);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    setMessage(null);
    setReview(null);
    try {
      const store = await runtime.store(),
        pending = await store.pending(),
        head = pending[0];
      if (!head || !canRecoverFinanceOperation(head)) {
        if (current === generation.current)
          setMessage(head ? "finance.recovery.unconfirmed" : "finance.recovery.empty");
        return;
      }
      const next = await store.reviewRecovery(head.operationId);
      const docs = await store.documents();
      if (current !== generation.current) return;
      setReview(next);
      setDocuments(docs);
      await runtime.refresh(null);
    } catch (failure) {
      if (current === generation.current) setError(failure);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [runtime]);

  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);

  const choose = async (choice: "server" | "local") => {
    if (!review || busy || resolving.current || !connection.online) return;
    resolving.current = true;
    setBusy(true);
    setError(null);
    try {
      await (await runtime.store()).resolve(review.operation.operationId, { token: review.token, choice });
    } catch (failure) {
      // Every failed decision needs a fresh comparison, especially after another tab edits it.
      setReview(null);
      setError(failure);
      resolving.current = false;
      setBusy(false);
      return;
    }
    await runtime.refresh(null);
    void runtime.synchronize();
    resolving.current = false;
    setBusy(false);
    onClose();
  };

  if (exporting) return <FinanceRecoveryExport runtime={runtime} onClose={() => setExporting(false)} />;
  const serverMissing = !review?.canonical || review.canonical.deleted;
  const localAllowed =
    !!review && (review.operation.change.type.endsWith(".create") ? !review.canonical : !serverMissing);
  const errorMessage =
    error instanceof FinanceLocalError && error.code === "stale_recovery_review"
      ? t("finance.recovery.staleReview")
      : error instanceof FinanceLocalError &&
          ["recovery_not_rejected", "recovery_unknown_dependency"].includes(error.code)
        ? t("finance.recovery.unconfirmed")
        : error != null
          ? financeErrorMessage(error, t)
          : null;

  return (
    <Modal
      titulo={t("finance.sync.review")}
      sub={t("finance.recovery.intro")}
      largo
      onClose={onClose}
      acoes={
        <>
          <button type="button" className={controls.cancel} onClick={onClose}>
            {t("common.close")}
          </button>
          <button type="button" className={controls.cancel} disabled={busy} onClick={() => setExporting(true)}>
            {t("finance.sync.export")}
          </button>
          <button
            type="button"
            className={controls.cancel}
            disabled={busy || !connection.online}
            onClick={() => void load()}
          >
            {t("finance.recovery.reload")}
          </button>
        </>
      }
    >
      {busy && !review && (
        <p className={styles.recoveryNotes} role="status">
          {t("common.loading")}
        </p>
      )}
      {message && (
        <p className={styles.recoveryNotes} role="status">
          {t(message)}
        </p>
      )}
      {errorMessage && (
        <p className={styles.saveError} role="alert">
          {errorMessage}
        </p>
      )}
      {!connection.online && <p className={styles.recoveryNotes}>{t("finance.recovery.onlineRequired")}</p>}
      {review && (
        <>
          <RecoveryComparison review={review} documents={documents} />
          <div className={styles.recoveryNotes}>
            <p>{t("finance.recovery.retained")}</p>
            {review.subsequent.length > 0 && (
              <p>{t("finance.recovery.subsequent", { count: review.subsequent.length })}</p>
            )}
            {!localAllowed && <p>{t("finance.recovery.localUnavailable")}</p>}
          </div>
          <div className={styles.recoveryChoices}>
            <div>
              <p>{t("finance.recovery.localHint")}</p>
              <button
                type="button"
                className={controls.cancel}
                disabled={busy || !connection.online || !localAllowed}
                onClick={() => void choose("local")}
              >
                {t("finance.recovery.applyLocal")}
              </button>
            </div>
            <div>
              <p>{t("finance.recovery.serverHint")}</p>
              <button
                type="button"
                className={controls.cancel}
                disabled={busy || !connection.online}
                onClick={() => void choose("server")}
              >
                {t(serverMissing ? "finance.recovery.keepMissing" : "finance.recovery.keepServer")}
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
