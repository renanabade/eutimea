// Janela de novidades (WhatsNewNotice): nunca por cima de "Crie seu primeiro hábito" e nunca para
// quem criou a conta depois do lançamento desta versão.
import { describe, expect, it } from "vitest";
import { WHATS_NEW_RELEASE_DATE, whatsNewDecision } from "../src/features/today/whatsNewGate";
import { anyOverlayOpen, markOverlayOpen } from "../src/lib/overlayPresence";

const NOW = Date.parse("2027-01-05T12:00:00Z");

describe("quem vê as novidades", () => {
  it("conta antiga com hábito vê", () => {
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "show",
    );
  });

  it("conta antiga sem nenhum hábito não vê (espera ter um hábito)", () => {
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: false, hasRhythmItem: false, now: NOW })).toBe(
      "wait",
    );
  });

  it("conta criada no lançamento ou depois nunca vê, mesmo com hábito", () => {
    expect(whatsNewDecision({ createdAt: WHATS_NEW_RELEASE_DATE, isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
    expect(whatsNewDecision({ createdAt: "2026-12-30 08:00:00", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
  });

  it("conta de menos de 12 horas grava o marco em silêncio; demo e data inválida não abrem", () => {
    expect(whatsNewDecision({ createdAt: "2027-01-05T06:00:00Z", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: true, hasRhythmItem: true, now: NOW })).toBe(
      "wait",
    );
    expect(whatsNewDecision({ createdAt: undefined, isDemo: false, hasRhythmItem: true, now: NOW })).toBe("wait");
  });
});

describe("janelas abertas", () => {
  it("registra e libera cada janela aberta", () => {
    expect(anyOverlayOpen()).toBe(false);
    const releaseA = markOverlayOpen();
    const releaseB = markOverlayOpen();
    releaseA();
    expect(anyOverlayOpen()).toBe(true);
    releaseB();
    releaseB();
    expect(anyOverlayOpen()).toBe(false);
  });
});
