import { expect, it } from "vitest";
import { durableAssistantEnabled } from "../worker/assistant/rollout";
import type { Env } from "../worker/env";

it("uses the durable assistant for every account when the production rollout is enabled", () => {
  const env = { APP_ENV: "production", ASSISTANT_V2: "1", ASSISTANT_V2_USERS: "someone-else" } as Env;
  expect(durableAssistantEnabled(env, "current-account")).toBe(true);
});
