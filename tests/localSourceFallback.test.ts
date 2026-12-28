// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { writeRhythmIfLocal } from "../src/lib/rhythm";
import { writeListIfLocal } from "../src/lib/lists";
import { writeWorkoutIfLocal } from "../src/lib/workout";

// Réplica que não abriu: perguntar se a fonte é dela lança, como `store()` faz após falha de abertura.
const broken = {
  isRhythmSource: async () => {
    throw new Error("unreadable_local_data");
  },
  isListSource: async () => {
    throw new Error("unreadable_local_data");
  },
  isWorkoutSource: async () => {
    throw new Error("unreadable_local_data");
  },
  write: async () => {
    throw new Error("não deveria escrever");
  },
} as never;

it("réplica quebrada responde 'não é minha' e deixa a escrita seguir pela API", async () => {
  const change = { type: "completion.set", id: "k", source_id: "s", data: { source_key: "k", done: true } } as never;
  await expect(writeRhythmIfLocal(broken, "s", change)).resolves.toBe(false);
  await expect(writeListIfLocal(broken, "s", change)).resolves.toBe(false);
  await expect(writeWorkoutIfLocal(broken, "s", change)).resolves.toBe(false);
});
