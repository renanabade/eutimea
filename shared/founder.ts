// shared/founder.ts: 2027 Founder batch: dates, slots and the SINGLE rule for the batch state.
// The Worker decides pages, form, banner and sending with this function; the client only uses the dates
// (the banner disappears on its own at the end even with the API response cached).

/** 00h00 on 01/01/2027 in Brasília: the batch closes. */
export const FOUNDER_END = Date.parse("2027-01-01T03:00:00Z");
/** Whoever paid at the last minute can still register the Pix for one more day. */
export const FOUNDER_FORM_GRACE_END = Date.parse("2027-01-02T03:00:00Z");
/** 00h00 on 30/12 in Brasília: the banner starts saying "last hours". */
export const FOUNDER_FINAL_HOURS = Date.parse("2026-12-30T03:00:00Z");
export const FOUNDER_SPOTS = 50;

export type FounderMode = "off" | "preview" | "on";
export type FounderClosed = "ended" | "sold_out" | null;

export interface FounderState {
  mode: FounderMode;
  /** Pages respond (with or without a preview notice). */
  visible: boolean;
  /** Why the page shows "batch closed" instead of the offer. */
  closed: FounderClosed;
  /** Web banner and email sending. */
  banner: boolean;
  /** The Pix form POST writes. */
  formAccepts: boolean;
}

export function founderMode(flag: string | undefined | null): FounderMode {
  if (flag === "1") return "on";
  if (flag === "preview") return "preview";
  return "off";
}

export function founderState(flag: string | undefined | null, now: number, sold: number): FounderState {
  const mode = founderMode(flag);
  const closed: FounderClosed = now >= FOUNDER_END ? "ended" : sold >= FOUNDER_SPOTS ? "sold_out" : null;
  return {
    mode,
    visible: mode !== "off",
    closed,
    banner: mode === "on" && closed === null,
    formAccepts: mode === "on" && now < FOUNDER_FORM_GRACE_END,
  };
}
