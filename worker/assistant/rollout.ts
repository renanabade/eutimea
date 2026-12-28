import type { Env } from "../env";
export function durableAssistantEnabled(env: Env, userId: string) {
  void userId;
  return env.ASSISTANT_V2 === "1";
}
