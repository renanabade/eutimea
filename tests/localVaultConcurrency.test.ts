import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { openAcademicVault } from "../src/features/academic/local/vault";
import { openAgendaVault } from "../src/features/agenda/local/vault";
import { openCycleVault } from "../src/features/cycle/local/vault";
import { openFinanceVault } from "../src/features/finance/local/vault";
import { openListVault } from "../src/features/list/local/vault";
import { openNoteVault } from "../src/features/note/local/vault";
import { openOrganizationVault } from "../src/features/organization/local/vault";
import { openReadingVault } from "../src/features/reading/local/vault";
import { openRhythmVault } from "../src/features/rhythm/local/vault";
import { openShoppingVault } from "../src/features/shopping/local/vault";
import { openWorkoutVault } from "../src/features/workout/local/vault";
import { openWritingVault } from "../src/features/writing/local/vault";

type Vault = {
  encrypt(value: unknown, store: string, id: string): Promise<unknown>;
  decrypt<T>(value: never, store: string, id: string): Promise<T>;
};
const vaults: Record<string, (namespace: string) => Promise<Vault>> = {
  academic: openAcademicVault,
  agenda: openAgendaVault,
  cycle: openCycleVault,
  finance: (ns) => openFinanceVault(ns, false),
  list: openListVault,
  note: openNoteVault,
  organization: openOrganizationVault,
  reading: openReadingVault,
  rhythm: openRhythmVault,
  shopping: openShoppingVault,
  workout: openWorkoutVault,
  writing: openWritingVault,
} as never;

it.each(Object.keys(vaults))("duas abas abrindo o cofre %s pela primeira vez usam a mesma chave", async (name) => {
  const namespace = `concurrent-${name}-${crypto.randomUUID()}`;
  const [first, second] = await Promise.all([vaults[name](namespace), vaults[name](namespace)]);
  const sealed = await first.encrypt({ text: "sintético" }, "docs", "a");
  await expect(second.decrypt(sealed as never, "docs", "a")).resolves.toEqual({ text: "sintético" });
});
