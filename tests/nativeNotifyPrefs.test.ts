import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFY_PREFS,
  LEGACY_NOTIFY_PREFS,
  enableDailyReminderOnly,
  getNotifyPrefs,
  migrateNotifyPrefs,
  setNotifyPrefs,
} from "../src/lib/nativeNotifyPrefs";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    window: { dispatchEvent: () => true },
  });
});

describe("notificações só por pedido (#73)", () => {
  it("conta nova sem permissão cai no padrão novo: só lembretes por item, sem resumo, check-ins, ausência nem ferramentas aposentadas", () => {
    migrateNotifyPrefs("a", false);
    expect(getNotifyPrefs("a")).toEqual(DEFAULT_NOTIFY_PREFS);
    expect(DEFAULT_NOTIFY_PREFS).toMatchObject({
      summary: null,
      away: false,
      checkins: { manha: null, tarde: null, noite: null },
      rhythm: true,
      bills: false,
      study: false,
    });
  });

  it("quem já tinha a permissão segue recebendo o que recebia, inclusive campos que faltavam", () => {
    store.set("eut:notify-prefs:b", JSON.stringify({ rhythm: false }));
    migrateNotifyPrefs("b", true);
    expect(getNotifyPrefs("b")).toEqual({ ...LEGACY_NOTIFY_PREFS, rhythm: false });
    // Sem nada salvo e com permissão: grava o padrão antigo por extenso.
    migrateNotifyPrefs("c", true);
    expect(JSON.parse(store.get("eut:notify-prefs:c")!)).toEqual(LEGACY_NOTIFY_PREFS);
    // Roda uma vez só: depois disso a escolha da pessoa vale.
    setNotifyPrefs("c", { ...LEGACY_NOTIFY_PREFS, away: false });
    migrateNotifyPrefs("c", true);
    expect(getNotifyPrefs("c").away).toBe(false);
  });

  it("aceitar a oferta liga só o lembrete diário e não mexe no que a pessoa já escolheu", () => {
    enableDailyReminderOnly("d");
    expect(getNotifyPrefs("d")).toEqual({ ...DEFAULT_NOTIFY_PREFS, rhythm: true });
    setNotifyPrefs("e", { ...LEGACY_NOTIFY_PREFS, rhythm: false });
    enableDailyReminderOnly("e");
    expect(getNotifyPrefs("e")).toEqual({ ...LEGACY_NOTIFY_PREFS, rhythm: true });
  });
});
