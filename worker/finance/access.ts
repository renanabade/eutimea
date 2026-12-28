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

/** userId comes from server authentication, never from the body of a request or of a tool. */
export interface FinanceContext {
  env: Env;
  userId: string;
  /** Identity of the authenticated effect; absent in normal interface operations. */
  mutation?: { key: string; tool: string; inputHash: string };
  /** Filled in by the authenticated adapter after validating the whole operation. */
  sync?: {
    operationId: string;
    resource: FinanceSyncResource;
    id: string;
    baseVersion: number | null;
    inputHash: string;
  };
  /** Resolved once per request in `requireFinance`. */
  access?: FinanceAccess;
}

/**
 * `premium` false = free preview: only the current month in the account's time zone (`shared/premium/limits.ts`).
 */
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

/** Domain failure; each adapter decides how to present it. */
export class FinanceError extends Error {
  constructor(
    readonly code: FinanceErrorCode,
    readonly details: { feature?: "finance"; limit?: string; month?: string } = {},
  ) {
    super(code);
    this.name = "FinanceError";
  }
}

/**
 * Each operation checks the current right; losing the plan never deletes data, it only narrows the window to the
 * current-month preview.
 */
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

/** Features without a preview (another book, the Assistant): only with full Finance. */
export async function requireFinanceFull(ctx: FinanceContext): Promise<FinanceAccess> {
  const access = await requireFinance(ctx);
  if (!access.premium) throw new FinanceError("premium_required", { feature: "finance" });
  return access;
}

/** In the preview, an entry can only be (and stay) in the current month. */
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
