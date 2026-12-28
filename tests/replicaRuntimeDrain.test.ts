import { afterEach, describe, expect, it, vi } from "vitest";
import { WritingRuntime } from "../src/features/writing/local/runtime";
import { AgendaRuntime } from "../src/features/agenda/local/runtime";
import { AcademicRuntime } from "../src/features/academic/local/runtime";
import { NoteRuntime } from "../src/features/note/local/runtime";
import { OrganizationRuntime } from "../src/features/organization/local/runtime";
import { ReadingRuntime } from "../src/features/reading/local/runtime";
import { ShoppingRuntime } from "../src/features/shopping/local/runtime";
import { RhythmRuntime } from "../src/features/rhythm/local/runtime";
import { CycleRuntime } from "../src/features/cycle/local/runtime";
import { WorkoutRuntime } from "../src/features/workout/local/runtime";
import { openWritingLocal } from "../src/features/writing/local/store";
import { openAgendaLocal } from "../src/features/agenda/local/store";
import { openAcademicLocal } from "../src/features/academic/local/store";
import { openNoteLocal } from "../src/features/note/local/store";
import { openOrganizationLocal } from "../src/features/organization/local/store";
import { openReadingLocal } from "../src/features/reading/local/store";
import { openShoppingLocal } from "../src/features/shopping/local/store";
import { openRhythmLocal } from "../src/features/rhythm/local/store";
import { openCycleLocal } from "../src/features/cycle/local/store";
import { openWorkoutLocal } from "../src/features/workout/local/store";
import type { User } from "../shared/types";

vi.mock("../src/features/writing/local/store", () => ({ openWritingLocal: vi.fn(), WritingLocalError: Error }));
vi.mock("../src/features/agenda/local/store", () => ({ openAgendaLocal: vi.fn(), AgendaLocalError: Error }));
vi.mock("../src/features/academic/local/store", () => ({ openAcademicLocal: vi.fn(), AcademicLocalError: Error }));
vi.mock("../src/features/note/local/store", () => ({ openNoteLocal: vi.fn(), NoteLocalError: Error }));
vi.mock("../src/features/organization/local/store", () => ({
  openOrganizationLocal: vi.fn(),
  OrganizationLocalError: Error,
}));
vi.mock("../src/features/reading/local/store", () => ({ openReadingLocal: vi.fn(), ReadingLocalError: Error }));
vi.mock("../src/features/shopping/local/store", () => ({ openShoppingLocal: vi.fn(), ShoppingLocalError: Error }));
vi.mock("../src/features/rhythm/local/store", () => ({ openRhythmLocal: vi.fn(), RhythmLocalError: Error }));
vi.mock("../src/features/cycle/local/store", () => ({ openCycleLocal: vi.fn(), CycleLocalError: Error }));
vi.mock("../src/features/workout/local/store", () => ({ openWorkoutLocal: vi.fn(), WorkoutLocalError: Error }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe.each([
  ["Caderno", WritingRuntime, openWritingLocal],
  ["Agenda", AgendaRuntime, openAgendaLocal],
  ["Estudos", AcademicRuntime, openAcademicLocal],
  ["Nota", NoteRuntime, openNoteLocal],
  ["Organização", OrganizationRuntime, openOrganizationLocal],
  ["Leituras", ReadingRuntime, openReadingLocal],
  ["Compras", ShoppingRuntime, openShoppingLocal],
  ["Ritmo", RhythmRuntime, openRhythmLocal],
  ["Casa", CycleRuntime, openCycleLocal],
  ["Treino", WorkoutRuntime, openWorkoutLocal],
] as const)("%s: write during sync shutdown", (_name, Runtime, open) => {
  it("sends the late change without requiring another edit or reconnection", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", { getItem: () => "device-test" });
    vi.stubGlobal("BroadcastChannel", undefined);
    let finish!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let pending = 0;
    const sync = vi
      .fn()
      .mockImplementationOnce(() => inFlight)
      .mockImplementation(async () => {
        pending = 0;
      });
    vi.mocked(open).mockResolvedValue({
      rememberSession: vi.fn(),
      status: async () => ({ ready: true, pending, blocked: 0 }),
      write: async () => {
        pending++;
        return {};
      },
      sync,
      close: vi.fn(),
    } as never);
    const runtime = new Runtime({ id: "account-test" } as User);
    try {
      await runtime.start();
      expect(sync).toHaveBeenCalledOnce();
      await runtime.write({} as never);
      finish();
      await expect.poll(() => sync.mock.calls.length, { timeout: 1000 }).toBe(2);
      await expect.poll(() => runtime.snapshot().pending).toBe(0);
    } finally {
      finish();
      await runtime.close();
    }
  });

  it.each(["offline", "closed", "error"])(
    "preserves the pending change and interrupts the send on %s",
    async (reason) => {
      const connection = { onLine: true };
      vi.stubGlobal("navigator", connection);
      vi.stubGlobal("window", new EventTarget());
      vi.stubGlobal("localStorage", { getItem: () => "device-test" });
      vi.stubGlobal("BroadcastChannel", undefined);
      let finish!: () => void, fail!: (error: unknown) => void;
      const inFlight = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      let pending = 0;
      const sync = vi.fn(() => inFlight);
      vi.mocked(open).mockResolvedValue({
        rememberSession: vi.fn(),
        status: async () => ({ ready: true, pending, blocked: 0 }),
        write: async () => {
          pending++;
          return {};
        },
        sync,
        close: vi.fn(),
      } as never);
      const runtime = new Runtime({ id: "account-test" } as User);
      try {
        await runtime.start();
        const sending = runtime.synchronize();
        await runtime.write({} as never);
        if (reason === "offline") connection.onLine = false;
        if (reason === "closed") await runtime.close();
        if (reason === "error") fail("network unavailable");
        else finish();
        await sending;
        expect(sync).toHaveBeenCalledOnce();
        expect(pending).toBe(1);
      } finally {
        finish();
        await runtime.close();
      }
    },
  );
});
