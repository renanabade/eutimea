import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { organizationRuntime, type OrganizationConnection } from "@/features/organization/local/runtime";

const empty: OrganizationConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  syncing: false,
  online: false,
  revision: 0,
  error: null,
};
const emptySnapshot = () => empty;
const emptySubscribe = () => () => {};

export function useOrganizationConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? organizationRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

export function useLocalOrganization() {
  const { runtime, state, userId } = useOrganizationConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["organization-local", userId] });
  }, [qc, userId, state.revision]);
  return {
    runtime,
    state,
    query: useQuery({
      queryKey: ["organization-local", userId],
      enabled: !!runtime && state.ready,
      networkMode: "always",
      retry: false,
      queryFn: () => runtime!.store().then((store) => store.view()),
    }),
  };
}
