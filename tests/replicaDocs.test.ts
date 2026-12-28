import { expect, it } from "vitest";
import { replicaBaseline, replicaDelta } from "../src/lib/replicaDocs";

type Doc = { id: string; version: number };
const key = (doc: Doc) => doc.id;

it("re-encrypts only what changed in a pull page and deletes only what left the replica", () => {
  const baseline = replicaBaseline<Doc>(
    [
      { id: "a", version: 1 },
      { id: "b", version: 1 },
      { id: "c", version: 1 },
    ],
    key,
  );
  const delta = replicaDelta<Doc>(
    [
      { id: "a", version: 1 },
      { id: "b", version: 2 },
      { id: "d", version: 1 },
    ],
    key,
    baseline,
  );
  expect(delta.changed.map(key)).toEqual(["b", "d"]);
  expect(delta.removed).toEqual(["c"]);
  delta.commit();
  expect(
    replicaDelta<Doc>(
      [
        { id: "a", version: 1 },
        { id: "b", version: 2 },
        { id: "d", version: 1 },
      ],
      key,
      baseline,
    ).changed,
  ).toEqual([]);
});

it("rewrites everything when there is no baseline read under the sync lock", () => {
  const delta = replicaDelta<Doc>([{ id: "a", version: 1 }], key);
  expect(delta.changed).toHaveLength(1);
  expect(delta.removed).toBeNull();
});
