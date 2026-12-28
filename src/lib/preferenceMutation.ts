import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { sessionEpoch } from "./sessionEpoch";

/** Settings writes share a queue and cannot outlive the identity that opened them. */
export function preferenceMutationOptions<Input, Result>(
  client: QueryClient,
  name: string,
  queryKey: QueryKey,
  save: (input: Input) => Promise<Result>,
  accept: (result: Result) => void,
) {
  const owner = client.getQueryData<{ id: string }>(["auth", "me"])?.id;
  const epoch = sessionEpoch();
  const current = () =>
    !!owner && epoch === sessionEpoch() && client.getQueryData<{ id: string }>(["auth", "me"])?.id === owner;
  return {
    mutationKey: [name],
    scope: { id: `${name}:${owner}` },
    networkMode: "always" as const,
    retry: false as const,
    onMutate: async () => {
      await client.cancelQueries({ queryKey });
    },
    mutationFn: async (input: Input) => {
      if (!current()) throw new Error("stale_session");
      const result = await save(input);
      if (!current()) throw new Error("stale_session");
      return result;
    },
    onSuccess: (result: Result) => {
      if (current()) accept(result);
    },
  };
}
