import { expect, test, vi } from "vitest";
const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock("dexie", () => ({
  Dexie: class {
    version() {
      return { stores: () => this };
    }
    async open() {}
    close() {}
    table() {
      return {
        get: async (id: string) => records.get(id),
        add: async (value: { id: string }) => {
          if (records.has(value.id)) {
            const error = new Error("Key already exists");
            error.name = "ConstraintError";
            throw error;
          }
          records.set(value.id, value);
        },
      };
    }
  },
}));
import { openTaskVault } from "../src/features/tasks/local/vault";

test("concurrent first composers share the persisted encryption key and can reopen each other's draft", async () => {
  const [first, second] = await Promise.all([openTaskVault("concurrent-test"), openTaskVault("concurrent-test")]);
  const encrypted = await first.encrypt({ text: "synthetic draft" }, "actions", "first");
  expect(await second.decrypt(encrypted, "actions", "first")).toEqual({ text: "synthetic draft" });
  const reopened = await openTaskVault("concurrent-test");
  expect(await reopened.decrypt(encrypted, "actions", "first")).toEqual({ text: "synthetic draft" });
  await expect(reopened.decrypt(encrypted, "actions", "different-id")).rejects.toThrow();
});
