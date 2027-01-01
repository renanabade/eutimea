import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";
import { connectFreshData, isNotePullHeld } from "@/lib/freshData";
import { taskRuntime } from "@/features/tasks/local/runtime";
import { listRuntime } from "@/features/list/local/runtime";
import { shoppingRuntime } from "@/features/shopping/local/runtime";
import { rhythmRuntime } from "@/features/rhythm/local/runtime";
import { cycleRuntime } from "@/features/cycle/local/runtime";
import { workoutRuntime } from "@/features/workout/local/runtime";
import { academicRuntime } from "@/features/academic/local/runtime";
import { noteRuntime } from "@/features/note/local/runtime";
import { agendaRuntime } from "@/features/agenda/local/runtime";
import { organizationRuntime } from "@/features/organization/local/runtime";
import { writingRuntime } from "@/features/writing/local/runtime";

/** Mounted once for the signed-in account; see src/lib/freshData.ts. */
export function FreshDataBridge({ user }: { user: User }) {
  const qc = useQueryClient();
  useEffect(() => {
    const note = noteRuntime(user);
    const organization = organizationRuntime(user);
    const writing = writingRuntime(user);
    return connectFreshData({
      channelName: `eut:fresh:${user.id}`,
      replicas: [
        taskRuntime(user),
        listRuntime(user),
        shoppingRuntime(user),
        rhythmRuntime(user),
        cycleRuntime(user),
        workoutRuntime(user),
        academicRuntime(user),
        agendaRuntime(user),
        organization,
        {
          snapshot: note.snapshot,
          subscribe: note.subscribe,
          synchronize: note.synchronize,
          editing: isNotePullHeld,
        },
        {
          snapshot: writing.snapshot,
          subscribe: writing.subscribe,
          synchronize: writing.synchronize,
          editing: isNotePullHeld,
        },
      ],
      onConfirmedWrite: (announce) =>
        qc.getMutationCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "success") announce();
        }),
      onOtherTab: () => {
        void qc.invalidateQueries({ queryKey: ["sources"] });
        void qc.invalidateQueries({ queryKey: ["categories"] });
        if (organization.snapshot().ready) void organization.synchronize();
        // The tabs share the same local database, so rereading it is enough and does not move an open page's version.
        if (writing.snapshot().ready) void writing.refresh().catch(() => {});
      },
    });
    // The gate is keyed by account in AuthGate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, user.id]);
  return null;
}
