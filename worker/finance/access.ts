import type { Env } from "../env";
import { requireFeature } from "../lib/entitlements";
import type { FinanceSyncResource } from "../../shared/finance/sync";
import { isValidTimeZone } from "../../shared/region";
import { localDay } from "../../shared/statistics";
import {
  financeDayInPreview,
  financePreviewBounds,
  financeScope,
  type FinanceScope,
} from "../../shared/premium/limits";

/** userId vem da autenticação no servidor, nunca do corpo de uma requisição ou de uma tool. */
export interface FinanceContext {
  env: Env;
  userId: string;
  /** Identidade do efeito autenticado; ausente nas operações normais da interface. */
  mutation?: { key: string; tool: string; inputHash: string };
  /** Preenchido pelo adaptador autenticado depois de validar a operação inteira. */
  sync?: {
    operationId: string;
    resource: FinanceSyncResource;
    id: string;
    baseVersion: number | null;
    inputHash: string;
  };
  /** Resolvido uma vez por requisição em `requireFinance`. */
  access?: FinanceAccess;
}

/** `premium` falso = prévia gratuita: só o mês corrente no fuso da conta (`shared/premium/limits.ts`). */
export interface FinanceAccess {
  premium: boolean;
  today: string;
  scope: FinanceScope;
  month: { start: string; end: string };
}

export type FinanceErrorCode =
  | "premium_required"
  | "not_found"
  | "limit_reached"
  | "last_book"
  | "account_not_found"
  | "invalid_transfer"
  | "invalid_charge_payment"
  | "nothing_to_update"
  | "idempotency_conflict"
  | "subscription_book_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "reset_required"
  | "snapshot_changed"
  | "resource_id_unavailable"
  | "account_mismatch"
  | "preview_limit";

/** Falha de domínio; cada adaptador decide como apresentá-la. */
export class FinanceError extends Error {
  constructor(
    readonly code: FinanceErrorCode,
    readonly details: { feature?: "finance"; limit?: string; month?: string } = {},
  ) {
    super(code);
    this.name = "FinanceError";
  }
}

/** Cada operação verifica o direito atual; perder o plano nunca exclui dados, só estreita a janela
 *  para a prévia do mês corrente. */
export async function requireFinance(ctx: FinanceContext): Promise<FinanceAccess> {
  if (ctx.access) return ctx.access;
  const [denied, user] = await Promise.all([
    requireFeature(ctx.env, ctx.userId, "finance"),
    ctx.env.DB.prepare("SELECT time_zone FROM users WHERE id=?1")
      .bind(ctx.userId)
      .first<{ time_zone: string | null }>(),
  ]);
  const timeZone = user?.time_zone && isValidTimeZone(user.time_zone) ? user.time_zone : "UTC";
  const today = localDay(new Date().toISOString(), timeZone);
  ctx.access = { premium: !denied, today, scope: financeScope(!denied, today), month: financePreviewBounds(today) };
  return ctx.access;
}

/** Recursos sem prévia (outro livro, o Assistente): só com o Financeiro completo. */
export async function requireFinanceFull(ctx: FinanceContext): Promise<FinanceAccess> {
  const access = await requireFinance(ctx);
  if (!access.premium) throw new FinanceError("premium_required", { feature: "finance" });
  return access;
}

/** Na prévia, um lançamento só pode estar (e ficar) no mês corrente. */
export function requireFinanceDay(access: FinanceAccess, ...days: (string | null | undefined)[]): void {
  if (access.premium) return;
  if (days.some((day) => day != null && !financeDayInPreview(day, access.today))) {
    throw new FinanceError("preview_limit", {
      feature: "finance",
      limit: "finance_month",
      month: access.today.slice(0, 7),
    });
  }
}
