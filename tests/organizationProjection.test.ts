import { expect, it } from "vitest";
import { applyOrganizationLocalChange, projectOrganizationDocuments } from "../src/features/organization/local/model";

it("does not replay an acknowledged create over its canonical document during synchronization", () => {
  const change = {
    type: "category.create" as const,
    id: "00000000-0000-4000-8000-000000000001",
    data: { name: "Leitura" },
  };
  const canonical = applyOrganizationLocalChange([], change, "owner").map((doc) => ({ ...doc, version: 2 }));
  expect(projectOrganizationDocuments(canonical, [{ change, receiptVersion: 2, problem: null }], "owner")).toEqual(
    canonical,
  );
});
