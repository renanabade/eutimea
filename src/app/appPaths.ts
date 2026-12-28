const PRIVATE_PATHS = new Set([
  "/login",
  "/signup",
  "/areas",
  "/now",
  "/settings",
  "/calendar",
  "/tasks",
  "/reading",
  "/finance",
  "/history",
  "/writing",
  "/scott",
  "/mod",
  "/assistant",
  "/agenda",
  "/rhythm",
  "/escrever",
  "/historico",
  "/onboarding",
  "/statistics",
  "/calendar-feeds",
  "/lists",
  "/shopping",
]);

export function isKnownPrivatePath(path: string) {
  return PRIVATE_PATHS.has(path) || path.startsWith("/areas/") || path.startsWith("/source/");
}
