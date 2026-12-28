// R2-09: o Progresso abre aos poucos na primeira semana, contado pelos dias em que a conta contou.
// A regra antiga (7 dias de conta com 3 contados) continua graduando, para ninguém voltar atrás.
import { describe, expect, it } from "vitest";
import { accountAgeDays, pauseCardMode, progressStage, stageFromStreak } from "../src/lib/progressStage";
import type { AccountStreakResponse } from "../src/lib/completion";

describe("progressStage", () => {
  it("dia 1, dia 2, dias 3 a 6 e graduado pelos dias contados", () => {
    expect(progressStage(0, 0)).toBe("day1");
    expect(progressStage(1, 0.2)).toBe("day1");
    expect(progressStage(2, 1)).toBe("day2");
    expect(progressStage(3, 2)).toBe("day3");
    expect(progressStage(6, 6.9)).toBe("day3");
    expect(progressStage(7, 6)).toBe("graduated");
    expect(progressStage(12, 30)).toBe("graduated");
  });

  it("quem voltou dias depois não pula etapa: vale o dia contado, não o calendário", () => {
    expect(progressStage(1, 4)).toBe("day1");
    expect(progressStage(2, 6.5)).toBe("day2");
  });

  it("regra antiga: 7 dias de conta e 3 contados gradua; com menos de 3 não", () => {
    expect(progressStage(3, 7)).toBe("graduated");
    expect(progressStage(2, 30)).toBe("day2");
    expect(progressStage(1, 30)).toBe("day1");
  });

  it("idade da conta a partir do created_at do banco (sem fuso) e valor inválido", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(accountAgeDays("2026-12-03 12:00:00", now)).toBe(7);
    expect(accountAgeDays("2026-12-09T12:00:00Z", now)).toBe(1);
    expect(accountAgeDays("lixo", now)).toBe(0);
    expect(accountAgeDays(undefined, now)).toBe(0);
  });

  const streak = (over: Partial<AccountStreakResponse>) =>
    ({ best: 0, credited_days: 0, ...over }) as AccountStreakResponse;
  it("servidor antigo sem credited_days usa a melhor sequência; 7 seguidos já gradua", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(stageFromStreak(streak({ best: 2, credited_days: undefined }), "2026-12-09 12:00:00", now)).toBe("day2");
    expect(stageFromStreak(streak({ best: 7, credited_days: 1 }), "2026-12-09 12:00:00", now)).toBe("graduated");
    expect(stageFromStreak(streak({ best: 1, credited_days: 3 }), "2026-11-01 12:00:00", now)).toBe("graduated");
  });
});

describe("cartão da pausa planejada", () => {
  const free = { days: [], used: 0, limit: 14, allowed: false };
  it("Premium vê o cartão completo em qualquer estágio", () => {
    expect(pauseCardMode({ ...free, allowed: true }, "day1", 0)).toBe("full");
  });
  it("grátis com pausa herdada de ex-Premium vê a pausa para poder encerrar", () => {
    expect(pauseCardMode({ ...free, days: ["2026-12-10"] }, "day1", 0)).toBe("active");
  });
  it("grátis sem pausa: prévia só graduado ou com 5 dias seguidos", () => {
    expect(pauseCardMode(free, "day3", 4)).toBeNull();
    expect(pauseCardMode(free, "day3", 5)).toBe("preview");
    expect(pauseCardMode(free, "graduated", 0)).toBe("preview");
    expect(pauseCardMode(undefined, "graduated", 9)).toBeNull();
  });
});
