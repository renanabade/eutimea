// src/features/today/whatsNewGate.ts — quem vê a janela de novidades (WhatsNewNotice). Regra pura:
//
//   • Conta criada depois do lançamento desta versão, ou há menos de 12 horas: nunca vê. O marco é
//     gravado em silêncio (já conhece o app como ele é).
//   • Conta sem nenhum hábito: não vê agora. Por cima de "Crie seu primeiro hábito" a janela atrasava
//     o primeiro passo; ela espera até a conta ter um hábito.
//   • Com outra janela aberta (comemoração, reforma, tour), fica para o próximo carregamento limpo.

/** Lançamento da versão que trouxe Estudos de volta (hint `whats-new-2027-01`). Acertar no dia de publicar:
 *  quem criou conta antes desta data e já tem um hábito vê a janela. */
export const WHATS_NEW_RELEASE_DATE = "2026-12-28T00:00:00Z";
export const EXISTING_ACCOUNT_MIN_AGE_MS = 12 * 60 * 60 * 1000;

export function parseCreatedAtMs(raw: string | undefined | null): number {
  if (!raw) return NaN;
  const iso = /[zZ]|[+-]\d{2}:\d{2}$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
  return new Date(iso).getTime();
}

export type WhatsNewDecision = "show" | "silent" | "wait";

export function whatsNewDecision(input: {
  createdAt: string | undefined | null;
  isDemo: boolean;
  hasRhythmItem: boolean;
  now?: number;
}): WhatsNewDecision {
  const created = parseCreatedAtMs(input.createdAt);
  if (input.isDemo || Number.isNaN(created)) return "wait";
  const now = input.now ?? Date.now();
  if (created >= Date.parse(WHATS_NEW_RELEASE_DATE) || now - created < EXISTING_ACCOUNT_MIN_AGE_MS) return "silent";
  return input.hasRhythmItem ? "show" : "wait";
}
