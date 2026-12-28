import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { workoutSyncOperationSchema, workoutSyncPullSchema } from "../../shared/workout/sync";
import { applyWorkoutOperation, pullWorkout, WorkoutSyncError } from "../workout/sync";
export const workoutRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_workout: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
workoutRoutes.onError((error, c) =>
  error instanceof WorkoutSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
workoutRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Workout-Account");
  if (expected && expected !== c.var.userId) throw new WorkoutSyncError("invalid_sync_operation");
  await next();
});
workoutRoutes.post("/sync/pull", zValidator("json", workoutSyncPullSchema), async (c) =>
  c.json(await pullWorkout(c.env, c.var.userId, c.req.valid("json"))),
);
workoutRoutes.post("/sync/push", zValidator("json", workoutSyncOperationSchema), async (c) =>
  c.json(await applyWorkoutOperation(c.env, c.var.userId, c.req.valid("json"))),
);
