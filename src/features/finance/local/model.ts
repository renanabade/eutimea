import type { Overview } from "../../../../shared/finance/contracts";
import { accountBalance, type AccountMovement } from "../../../../shared/finance/balances";
import {
  financeSyncOperationSchema,
  type FinanceSyncDocument,
  type FinanceSyncOperation,
  type FinanceSyncResource,
} from "../../../../shared/finance/sync";
import { FinanceLocalError } from "./transport";

type LocalChange<T> = T extends FinanceSyncOperation ? Omit<T, "operation_id" | "base_version"> : never;
export type FinanceLocalChange = LocalChange<FinanceSyncOperation>;

type Live<R extends FinanceSyncResource> = Extract<FinanceSyncDocument, { resource: R; deleted: false }>;
type Data<R extends FinanceSyncResource> = Live<R>["data"];

export function resourceKey(resource: FinanceSyncResource, id: string): string {
  return JSON.stringify([resource, id]);
}

function rows<R extends FinanceSyncResource>(documents: FinanceSyncDocument[], resource: R): Data<R>[] {
  return documents.filter((d): d is Live<R> => !d.deleted && d.resource === resource).map((d) => d.data as Data<R>);
}

function fail(code: string): never {
  throw new FinanceLocalError(code);
}

function defined<T extends object>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// D1 returns UTC with a space; local intents may use ISO with milliseconds.
const timestamp = (at: string) => Date.parse(at.includes("T") ? at : `${at.replace(" ", "T")}Z`);
const created = (a: { created_at: string }, b: { created_at: string }) =>
  timestamp(a.created_at) - timestamp(b.created_at);
const orderBooks = (a: Data<"book">, b: Data<"book">) =>
  Number(b.is_default) - Number(a.is_default) || a.position - b.position || created(a, b);
const nextPosition = (items: { position: number }[]) =>
  items.reduce((max, item) => Math.max(max, item.position), items[0]?.position ?? 0) + 1;

/**
 * Optimistic projection, never commit confirmation: versions are only those already known (zero identifies a
 * local-only creation). The server remains authoritative for rules, authorization, limits and concurrency. There is
 * no SQL, access or plan entitlements here.
 *
 * Writes validate by default. Replay of already accepted intents uses validate:false to tolerate changed remote
 * links. Only the principal can be restored by the before-doc; the queue keeps the intent even if there is not
 * enough fallback to project it. Resolving the default after a local deletion uses the remaining books; implicit
 * creation of a default and its IDs belong to the server and prevail on canonical confirmation.
 */
export function applyLocalChange(
  documents: FinanceSyncDocument[],
  change: FinanceLocalChange,
  at: string,
  options: { validate?: boolean; fallback?: FinanceSyncDocument | null } = {},
): FinanceSyncDocument[] {
  const validate = options.validate ?? true;
  if (validate) {
    change = financeSyncOperationSchema.parse({
      ...change,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: change.type.endsWith(".create") ? null : 1,
    });
  }
  const [resource, action] = change.type.split(".") as [FinanceSyncResource, string];
  const key = resourceKey(resource, change.id);
  const state = new Map(documents.map((d) => [resourceKey(d.resource, d.id), d]));
  let current = state.get(key);
  if (validate) {
    if (action === "create" && current) fail("resource_id_unavailable");
    if (action !== "create" && (!current || current.deleted)) fail("not_found");
  }
  if (action === "update" && (!current || current.deleted)) {
    const fallback = options.fallback;
    if (!fallback || fallback.deleted || fallback.resource !== resource || fallback.id !== change.id) return documents;
    current = fallback;
    state.set(key, fallback);
  }
  const all = () => [...state.values()];
  const find = <R extends FinanceSyncResource>(kind: R, id: string): Live<R> | undefined => {
    const doc = state.get(resourceKey(kind, id));
    return doc && !doc.deleted ? (doc as Live<R>) : undefined;
  };
  const put = (doc: FinanceSyncDocument) => state.set(resourceKey(doc.resource, doc.id), doc);
  const bookId = (id?: string | null): string | null => {
    const book = id ? find("book", id)?.data : rows(all(), "book").sort(orderBooks)[0];
    if (!book && validate) fail("not_found");
    return book?.id ?? id ?? null;
  };
  const requireAccount = (id: string, book: string | null, payment = false) => {
    const account = find("account", id)?.data;
    if (!account || account.book_id !== book || (payment && account.kind === "card")) fail("account_not_found");
  };
  const meta = { id: change.id, version: current?.version ?? 0, deleted: false as const };
  // A pull may deliver the create before recovering its lost receipt. Reapplying the intent preserves canonical
  // creation/order metadata, without duplicating the resource.
  const createdAt = current && !current.deleted ? current.data.created_at : at;

  switch (change.type) {
    case "book.create": {
      const before = find("book", change.id)?.data;
      put({
        ...meta,
        resource: "book",
        data: {
          ...change.data,
          id: change.id,
          is_default: before?.is_default ?? false,
          position: before?.position ?? nextPosition(rows(all(), "book")),
          created_at: createdAt,
        },
      });
      break;
    }
    case "book.update":
      put({ ...meta, resource: "book", data: { ...find("book", change.id)!.data, ...defined(change.data) } });
      break;
    case "account.create":
    case "account.update": {
      const data: Data<"account"> =
        change.type === "account.create"
          ? {
              institution: null,
              last4: null,
              opening_cents: 0,
              limit_cents: null,
              closing_day: null,
              due_day: null,
              pay_from_id: null,
              color: null,
              archived: false,
              statements: [],
              ...defined(change.data),
              id: change.id,
              position:
                find("account", change.id)?.data.position ??
                nextPosition(rows(all(), "account").filter((a) => a.book_id === change.data.book_id)),
              created_at: createdAt,
            }
          : { ...find("account", change.id)!.data, ...defined(change.data) };
      if (validate) {
        if (change.type === "account.create") bookId(data.book_id);
        if (change.type === "account.update" && data.pay_from_id === change.id) fail("account_not_found");
        if (data.pay_from_id !== null) requireAccount(data.pay_from_id, data.book_id, true);
        if (
          change.type === "account.update" &&
          change.data.kind === "card" &&
          rows(all(), "account").some((a) => a.pay_from_id === change.id)
        ) {
          fail("account_not_found");
        }
      }
      data.institution = data.institution || null;
      data.statements ??= [];
      // Server read/PATCH keep old card fields; only create cleans them.
      if (change.type === "account.create" && data.kind !== "card") {
        data.last4 = data.limit_cents = data.closing_day = data.due_day = data.pay_from_id = null;
        data.statements = [];
      }
      put({ ...meta, resource: "account", data });
      break;
    }
    case "transaction.create":
    case "transaction.update": {
      const data: Data<"transaction"> =
        change.type === "transaction.create"
          ? {
              dest_account_id: null,
              category: null,
              party: null,
              note: null,
              repeat_period: null,
              repeat_next: null,
              subscription_id: null,
              ...defined(change.data),
              id: change.id,
              created_at: createdAt,
            }
          : { ...find("transaction", change.id)!.data, ...defined(change.data) };
      if (data.kind !== "transfer") data.dest_account_id = null;
      else data.category = null;
      data.party = data.party || null;
      data.note = data.note || null;
      if (validate) {
        if (change.type === "transaction.create") bookId(data.book_id);
        requireAccount(data.account_id, data.book_id);
        if (data.kind === "transfer") {
          if (!data.dest_account_id || data.dest_account_id === data.account_id) fail("invalid_transfer");
          requireAccount(data.dest_account_id, data.book_id);
        }
        if (data.subscription_id !== null && data.kind !== "expense") fail("invalid_charge_payment");
        if (data.subscription_id !== null && find("subscription", data.subscription_id)?.data.book_id !== data.book_id)
          fail("not_found");
      }
      put({ ...meta, resource: "transaction", data });
      break;
    }
    case "subscription.create":
    case "subscription.update": {
      const before = find("subscription", change.id)?.data;
      const data: Data<"subscription"> =
        change.type === "subscription.create"
          ? {
              next_charge: null,
              card_label: null,
              note: null,
              active: true,
              book_id: null,
              account_id: null,
              category: null,
              charge_kind: "subscription",
              paid_charges: [],
              ends_on: null,
              total_cents: null,
              ...defined(change.data),
              id: change.id,
              created_at: createdAt,
            }
          : { ...before!, ...defined(change.data) };
      data.paid_charges ??= [];
      data.ends_on ??= null;
      data.total_cents ??= null;
      if (change.type === "subscription.create" || change.data.book_id !== undefined)
        data.book_id = bookId(change.data.book_id);
      else if (validate && data.book_id !== null) bookId(data.book_id);
      data.card_label = data.card_label || null;
      data.note = data.note || null;
      if (validate) {
        if (data.account_id !== null) requireAccount(data.account_id, data.book_id);
        if (
          before &&
          before.book_id !== data.book_id &&
          rows(all(), "transaction").some((t) => t.subscription_id === change.id && t.book_id !== data.book_id)
        ) {
          fail("subscription_book_conflict");
        }
      }
      put({ ...meta, resource: "subscription", data });
      break;
    }
    case "book.delete":
    case "account.delete":
    case "transaction.delete":
    case "subscription.delete": {
      if (!current || current.deleted) return documents;
      if (validate && resource === "book" && rows(all(), "book").length <= 1) fail("last_book");
      const deletedAccounts = new Set<string>();
      const deletedSubscriptions = new Set<string>();
      if (resource === "account") deletedAccounts.add(change.id);
      if (resource === "subscription") deletedSubscriptions.add(change.id);
      if (resource === "book") {
        for (const a of rows(all(), "account")) if (a.book_id === change.id) deletedAccounts.add(a.id);
        for (const s of rows(all(), "subscription")) if (s.book_id === change.id) deletedSubscriptions.add(s.id);
      }
      for (const doc of all()) {
        if (doc.deleted) continue;
        const remove =
          resourceKey(doc.resource, doc.id) === key ||
          (doc.resource === "account" && deletedAccounts.has(doc.id)) ||
          (doc.resource === "subscription" && deletedSubscriptions.has(doc.id)) ||
          (doc.resource === "transaction" &&
            ((resource === "book" && doc.data.book_id === change.id) ||
              deletedAccounts.has(doc.data.account_id) ||
              (doc.data.dest_account_id !== null && deletedAccounts.has(doc.data.dest_account_id))));
        if (remove) put({ resource: doc.resource, id: doc.id, version: doc.version, deleted: true, data: null });
        // account.delete clears these explicit references; book.delete uses the account/entry FKs and removes the
        // subscriptions whose book_id is the deleted book.
        else if (resource === "account" && doc.resource === "account" && doc.data.pay_from_id === change.id) {
          put({ ...doc, data: { ...doc.data, pay_from_id: null } });
        } else if (resource === "account" && doc.resource === "subscription" && doc.data.account_id === change.id) {
          put({ ...doc, data: { ...doc.data, account_id: null } });
        } else if (
          doc.resource === "transaction" &&
          doc.data.subscription_id !== null &&
          deletedSubscriptions.has(doc.data.subscription_id)
        ) {
          put({ ...doc, data: { ...doc.data, subscription_id: null } });
        }
      }
      break;
    }
  }
  return all();
}

/**
 * Same selection/ordering as the HTTP overview; legacy adoption is only projected. Creates no default book and does
 * not change the received documents during a read.
 */
export function localOverview(
  documents: FinanceSyncDocument[],
  query: { book?: string | null; month?: string | null } = {},
): Overview {
  const bookRows = rows(documents, "book").sort(orderBooks);
  const selected = query.book ? bookRows.find((b) => b.id === query.book) : bookRows[0];
  if (!selected) fail("not_found");
  const books = bookRows.map(({ created_at: _created, ...book }) => book);
  const book = books.find((b) => b.id === selected.id)!;
  const month = /^\d{4}-\d{2}$/.test(query.month ?? "") ? query.month! : null;
  const history = rows(documents, "transaction").filter((t) => t.book_id === book.id);
  const movements = new Map<string, AccountMovement>();
  const movement = (id: string) => {
    let row = movements.get(id);
    if (!row) {
      row = { entrou: 0, gastou: 0, mandou: 0, recebeu: 0 };
      movements.set(id, row);
    }
    return row;
  };
  for (const t of history) {
    const source = movement(t.account_id);
    if (t.kind === "income") source.entrou += t.amount_cents;
    else if (t.kind === "expense") source.gastou += t.amount_cents;
    else {
      source.mandou += t.amount_cents;
      if (t.dest_account_id !== null) movement(t.dest_account_id).recebeu += t.amount_cents;
    }
  }
  const accounts = rows(documents, "account")
    .filter((a) => a.book_id === book.id)
    .sort((a, b) => Number(a.kind === "card") - Number(b.kind === "card") || a.position - b.position || created(a, b))
    .map(({ position: _position, created_at: _created, ...account }) => ({
      ...account,
      statements: account.statements ?? [],
      ...accountBalance(account.opening_cents, account.kind, movement(account.id)),
    }));
  let selectedTransactions = history;
  if (month) {
    // Keeps the API's YYYY-MM acceptance, including its handling of 00/13.
    const [year, m] = month.split("-").map(Number);
    const end = `${m >= 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`}-01`;
    selectedTransactions = history.filter((t) => t.occurred_on >= `${month}-01` && t.occurred_on < end);
  }
  selectedTransactions.sort(
    (a, b) => compare(b.occurred_on, a.occurred_on) || created(b, a) || (month ? compare(b.id, a.id) : 0),
  );
  if (!month) selectedTransactions = selectedTransactions.slice(0, 200);
  const transactions = selectedTransactions.map(({ created_at: _created, ...t }) => t);
  const subscriptions = rows(documents, "subscription")
    .filter((s) => s.book_id === book.id || (book.is_default && s.book_id === null))
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        Number(a.next_charge === null) - Number(b.next_charge === null) ||
        compare(a.next_charge ?? "", b.next_charge ?? "") ||
        created(a, b),
    )
    .map((s) => ({ ...s, book_id: s.book_id ?? book.id }));
  return { books, book, accounts, transactions, subscriptions, month };
}
