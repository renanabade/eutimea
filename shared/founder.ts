// shared/founder.ts — Lote Fundador 2027: datas, vagas e a regra ÚNICA de estado do lote.
// O Worker decide páginas, formulário, banner e disparo por esta função; o cliente só usa as datas
// (o banner some sozinho no fim mesmo com a resposta da API em cache).

/** 00h00 de 01/01/2027 em Brasília: o lote fecha. */
export const FOUNDER_END = Date.parse("2027-01-01T03:00:00Z");
/** Quem pagou no último minuto ainda registra o Pix por mais um dia. */
export const FOUNDER_FORM_GRACE_END = Date.parse("2027-01-02T03:00:00Z");
/** 00h00 de 30/12 em Brasília: o banner passa a dizer "últimas horas". */
export const FOUNDER_FINAL_HOURS = Date.parse("2026-12-30T03:00:00Z");
export const FOUNDER_SPOTS = 50;

export type FounderMode = "off" | "preview" | "on";
export type FounderClosed = "ended" | "sold_out" | null;

export interface FounderState {
  mode: FounderMode;
  /** Páginas respondem (com ou sem aviso de prévia). */
  visible: boolean;
  /** Por que a página mostra "lote encerrado" em vez da oferta. */
  closed: FounderClosed;
  /** Banner da web e disparo de e-mails. */
  banner: boolean;
  /** POST do formulário Pix grava. */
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
