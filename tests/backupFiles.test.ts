import { afterEach, expect, it } from "vitest";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encryptBackup, decryptBackup, digestFile, removePlaintext } from "../scripts/backup-files.mjs";
let dir: string;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});
it("restores encrypted bytes and removes partial plaintext after a wrong password", async () => {
  dir = await mkdtemp(join(tmpdir(), "eutimea-backup-test-"));
  const input = join(dir, "input.sql"),
    encrypted = join(dir, "backup.enc"),
    restored = join(dir, "restored.sql");
  await writeFile(input, "CREATE TABLE synthetic(id TEXT);\nINSERT INTO synthetic VALUES ('área teste');");
  await encryptBackup(input, encrypted, "synthetic-test-passphrase");
  await decryptBackup(encrypted, restored, "synthetic-test-passphrase");
  expect(await digestFile(input)).toBe(await digestFile(restored));
  expect((await readFile(encrypted)).includes(Buffer.from("synthetic"))).toBe(false);
  await removePlaintext(restored);
  // O CBC não autentica: em ~1 de 256 sais a senha errada passa pelo padding e devolve lixo. O que nunca pode é voltar o original.
  const wrong = await decryptBackup(encrypted, restored, "wrong-passphrase").then(
    () => digestFile(restored),
    () => null,
  );
  if (wrong === null) expect(await stat(restored).catch(() => null)).toBeNull();
  expect(wrong).not.toBe(await digestFile(input));
  await removePlaintext(restored);
  await removePlaintext(input);
  expect(await stat(input).catch(() => null)).toBeNull();
});
