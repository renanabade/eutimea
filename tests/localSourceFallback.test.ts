// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { writeRhythmIfLocal } from "../src/lib/rhythm";
import { writeListIfLocal } from "../src/lib/lists";
import { writeWorkoutIfLocal } from "../src/lib/workout";

// Replica that did not open: asking whether the source belongs to it throws, as `store()` does after an open
// failure.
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

it("a broken replica answers 'not mine' and lets the write go through the API", async () => {
  const change = { type: "completion.set", id: "k", source_id: "s", data: { source_key: "k", done: true } } as never;
  await expect(writeRhythmIfLocal(broken, "s", change)).resolves.toBe(false);
  await expect(writeListIfLocal(broken, "s", change)).resolves.toBe(false);
  await expect(writeWorkoutIfLocal(broken, "s", change)).resolves.toBe(false);
});
