// News window (WhatsNewNotice): never on top of "Crie seu primeiro hábito" and never for someone who created the
// account after this version was released.
import { describe, expect, it } from "vitest";
import { WHATS_NEW_RELEASE_DATE, whatsNewDecision } from "../src/features/today/whatsNewGate";
import { anyOverlayOpen, markOverlayOpen } from "../src/lib/overlayPresence";

const NOW = Date.parse("2027-01-05T12:00:00Z");

describe("who sees the news", () => {
  it("an old account with a habit sees it", () => {
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "show",
    );
  });

  it("an old account with no habit does not see it (waits until there is a habit)", () => {
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: false, hasRhythmItem: false, now: NOW })).toBe(
      "wait",
    );
  });

  it("an account created at release or later never sees it, even with a habit", () => {
    expect(whatsNewDecision({ createdAt: WHATS_NEW_RELEASE_DATE, isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
    expect(whatsNewDecision({ createdAt: "2026-12-30 08:00:00", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
  });

  it("an account less than 12 hours old saves the mark silently; demo and invalid date do not open", () => {
    expect(whatsNewDecision({ createdAt: "2027-01-05T06:00:00Z", isDemo: false, hasRhythmItem: true, now: NOW })).toBe(
      "silent",
    );
    expect(whatsNewDecision({ createdAt: "2026-10-01 10:00:00", isDemo: true, hasRhythmItem: true, now: NOW })).toBe(
      "wait",
    );
    expect(whatsNewDecision({ createdAt: undefined, isDemo: false, hasRhythmItem: true, now: NOW })).toBe("wait");
  });
});

describe("open windows", () => {
  it("records and releases each open window", () => {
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
