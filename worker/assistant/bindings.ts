import type { Env } from "../env";
import type { AssistantCoordinator } from "./coordinator";
export async function coordinator(namespace: DurableObjectNamespace, name: string) {
  const { getAgentByName } = await import("agents");
  return getAgentByName<Env, AssistantCoordinator>(
    namespace as unknown as DurableObjectNamespace<AssistantCoordinator>,
    name,
  );
}
