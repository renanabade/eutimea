import { Hono } from "hono";
import { expect, it, vi } from "vitest";

it.each([
  "/protected",
  "/protected/plain",
  "/protected/caf%C3%A9",
  "/protected/line%0abreak",
  "/protected/cr%0dbreak",
  "/protected/ls%E2%80%A8break",
  "/protected/ps%E2%80%A9break",
])("applies the wildcard middleware on %s", async (path) => {
  const app = new Hono();
  const guard = vi.fn();
  app.use("/protected/*", async (_c, next) => {
    guard();
    await next();
  });
  app.get("/protected", (c) => c.text("index"));
  app.get("/protected/:name", (c) => c.text(c.req.param("name")));
  app.get("/public", (c) => c.text("public"));

  const response = await app.request(path);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(path === "/protected" ? "index" : decodeURIComponent(path.split("/").at(-1)!));
  expect(guard).toHaveBeenCalledTimes(1);
  expect((await app.request("/public")).status).toBe(200);
  expect(guard).toHaveBeenCalledTimes(1);
});
