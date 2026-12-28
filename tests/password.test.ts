import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "../worker/auth/password";

describe("password (auth MVP)", () => {
  it("verifica a senha correta", async () => {
    const hash = await hashPassword("segredo-forte-123");
    expect(await verifyPassword("segredo-forte-123", hash)).toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("segredo-forte-123");
    expect(await verifyPassword("outra-senha", hash)).toBe(false);
  });

  it("random salt: two hashes of the same password differ", async () => {
    const a = await hashPassword("igual");
    const b = await hashPassword("igual");
    expect(a).not.toBe(b);
    expect(await verifyPassword("igual", a)).toBe(true);
    expect(await verifyPassword("igual", b)).toBe(true);
  });

  it("rejects a malformed hash without throwing", async () => {
    expect(await verifyPassword("x", "lixo")).toBe(false);
  });
});
