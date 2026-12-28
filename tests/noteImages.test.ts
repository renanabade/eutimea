// tests/noteImages.test.ts: private Notebook images (shared/noteImages.ts, CONTRACTS §20).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

describe("Notebook images", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  // ASCII bytes so the response text can be compared; larger than one chunk to cross the split.
  const plain = "imagem-sintetica-".repeat(5000);
  const data = Buffer.from(plain).toString("base64");

  it("stores in encrypted chunks, returns only to whoever has access to the page, and disappears with the page", async () => {
    const owner = await h.createUser("Pessoa sintética");
    const other = await h.createUser("Outra pessoa");
    const page = (await h.request(owner.token, "POST", "/api/writing", { kind: "page", title: "Diário" })).json.page;
    const up = await h.request(owner.token, "POST", `/api/writing/${page.id}/images`, { mime: "image/webp", data });
    expect(up.status).toBe(201);
    const id = up.json.id as string;

    const chunks = (
      await h.db
        .prepare("SELECT data FROM note_image_chunks WHERE image_id = ?1 ORDER BY n")
        .bind(id)
        .all<{ data: string }>()
    ).results;
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => !chunk.data.includes(data.slice(0, 40)))).toBe(true);

    const read = await h.request(owner.token, "GET", `/api/writing/images/${id}`);
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("image/webp");
    expect(read.json).toBe(plain);
    expect((await h.request(other.token, "GET", `/api/writing/images/${id}`)).status).toBe(404);
    expect(
      (await h.request(other.token, "POST", `/api/writing/${page.id}/images`, { mime: "image/webp", data })).status,
    ).toBe(404);
    expect(
      (await h.request(owner.token, "POST", `/api/writing/${page.id}/images`, { mime: "image/svg+xml", data })).status,
    ).toBe(400);

    expect((await h.request(owner.token, "DELETE", `/api/writing/${page.id}`)).status).toBeLessThan(300);
    expect(
      (await h.db.prepare("SELECT COUNT(*) AS n FROM note_images WHERE id = ?1").bind(id).first<{ n: number }>())!.n,
    ).toBe(0);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM note_image_chunks WHERE image_id = ?1")
        .bind(id)
        .first<{ n: number }>())!.n,
    ).toBe(0);
  });
});

import { blocksToMd, mdToBlocks } from "../src/features/writing/richtext";
import { blocksToTiptapDoc, tiptapDocToBlocks } from "../src/features/writing/tiptapBridge";

describe("image in the page body", () => {
  it("the body stores only the reference and it goes through the editor without losing anything", () => {
    const md = "Antes\n\n[[image:abc-123]]\n\nDepois";
    const blocks = mdToBlocks(md);
    expect(blocks).toContainEqual({ kind: "image", imageId: "abc-123" });
    expect(blocksToMd(tiptapDocToBlocks(blocksToTiptapDoc(blocks)))).toBe(blocksToMd(blocks));
    // A link to an external image does not become a Notebook image.
    expect(mdToBlocks("![x](https://example.test/a.png)").some((block) => block.kind === "image")).toBe(false);
  });
});
