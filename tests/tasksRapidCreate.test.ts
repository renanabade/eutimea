import { describe, expect, it } from "vitest";
import { createRapidCreate } from "../src/features/tasks/rapidCreate";

function held() {
  let release!: (error?: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    release = (error) => (error ? reject(error) : resolve());
  });
  return { promise, release };
}

async function turn() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("rapid task creation", () => {
  it("holds all five while the first write has not returned yet", async () => {
    const titles = ["a", "b", "c", "d", "e"];
    const gates = new Map(titles.map((title) => [title, held()]));
    const started: string[] = [];
    const saved: string[] = [];
    const queue = createRapidCreate<string>(async (title) => {
      started.push(title);
      await gates.get(title)!.promise;
      saved.push(title);
    });

    for (const title of titles) queue.push(title);

    expect(started).toEqual(["a"]);
    expect(saved).toEqual([]);
    expect(queue.getSnapshot().pending).toEqual(["b", "c", "d", "e"]);
    expect(queue.getSnapshot().failed).toBeNull();

    for (const title of titles) {
      gates.get(title)!.release();
      await turn();
    }

    expect(saved).toEqual(titles);
    expect(queue.getSnapshot().pending).toEqual([]);
    expect(queue.getSnapshot().failed).toBeNull();
  });

  it("stops at the one that failed, keeps the order and retry resumes from there", async () => {
    const titles = ["a", "b", "c", "d", "e"];
    const gates = new Map(titles.map((title) => [title, held()]));
    let failC = true;
    const saved: string[] = [];
    const queue = createRapidCreate<string>(async (title) => {
      await gates.get(title)!.promise;
      if (title === "c" && failC) throw new Error("save failed");
      saved.push(title);
    });

    for (const title of titles) queue.push(title);
    gates.get("a")!.release();
    await turn();
    gates.get("b")!.release();
    await turn();
    gates.get("c")!.release();
    await turn();

    expect(saved).toEqual(["a", "b"]);
    expect(queue.getSnapshot().failed).toBe("c");
    expect(queue.getSnapshot().pending).toEqual(["d", "e"]);

    gates.set("f", held());
    queue.push("f");
    expect(queue.getSnapshot().pending).toEqual(["d", "e", "f"]);
    expect(saved).toEqual(["a", "b"]);

    failC = false;
    queue.retry();
    gates.get("c")!.release();
    await turn();
    for (const title of ["d", "e", "f"]) {
      gates.get(title)!.release();
      await turn();
    }

    expect(saved).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(queue.getSnapshot().pending).toEqual([]);
    expect(queue.getSnapshot().failed).toBeNull();
  });
});
