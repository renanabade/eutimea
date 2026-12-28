import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { openBackup, sealBackup, verifySql } from "../scripts/backup-sealed.mjs";

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  return { spki: publicKey.toString("base64"), pkcs8: privateKey.toString("base64") };
};
const sql = "CREATE TABLE t (id TEXT PRIMARY KEY, v TEXT);\nINSERT INTO t VALUES('a','texto sintético');\n";

it("the sealed backup opens only with the pair's private key and rejects any tampering", () => {
  const keys = pair(),
    other = pair();
  const sealed = sealBackup(sql, keys.spki);
  expect(sealed.includes(Buffer.from("texto sintético"))).toBe(false);
  expect(openBackup(sealed, keys.pkcs8).sql).toBe(sql);
  expect(verifySql(sql)).toEqual({ t: 1 });

  expect(() => openBackup(sealed, other.pkcs8)).toThrow();
  const headerEnd = sealed.indexOf(0x0a, sealed.indexOf(0x0a) + 1);
  const tamperedHeader = Buffer.from(sealed);
  tamperedHeader[headerEnd - 3] ^= 1;
  expect(() => openBackup(tamperedHeader, keys.pkcs8)).toThrow();
  const tamperedBody = Buffer.from(sealed);
  tamperedBody[tamperedBody.length - 20] ^= 1;
  expect(() => openBackup(tamperedBody, keys.pkcs8)).toThrow();
});
