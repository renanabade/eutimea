import { clearFirstAction } from "./firstAction";
import { saveDownload } from "./download";
// src/lib/auth.ts: auth state via TanStack Query over /api/auth/*. The gate's anti-flash boot (CONTRACTS §11) is
// handled by showing a shield while /me resolves.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";
import type {
  Login,
  Register,
  UpdateMe,
  ResetRequest,
  ResetConfirm,
  ResetKeys,
  ChangePassword,
  VerifyConfirm,
  SignupVerifyConfirm,
  UnlockRequest,
  ResetCodeKeys,
  ResetCodeConfirm,
  GoogleLogin,
  AppleLogin,
} from "@shared/schemas";
import { api, ApiError } from "./api";
import { unlockWithPassword } from "./crypto/session";
import { isLocalSession, setLocalSession } from "./sessionMode";
import { sessionEpoch, advanceSessionEpoch } from "./sessionEpoch";
import { preferenceMutationOptions } from "./preferenceMutation";
import { rememberSessionOwner } from "./sessionOwner";
import { isInvitePath } from "./native";

export const ME_KEY = ["auth", "me"] as const;
function storageItem(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function locallySignedOut() {
  try {
    return localStorage.getItem("eut:local-signed-out") === "1";
  } catch {
    return false;
  }
}
export async function restoreLocalAuth(): Promise<User | null> {
  try {
    if (locallySignedOut()) return null;
    if (localStorage.getItem("eut.tasks.session")) {
      const { restoreTaskSession } = await import("@/features/tasks/local/session");
      const user = await restoreTaskSession();
      if (user) return user;
    }
    if (!localStorage.getItem("eut.finance.session")) return null;
    const { restoreFinanceSession } = await import("@/features/finance/local/session");
    const user = await restoreFinanceSession();
    return user;
  } catch {
    return null;
  }
}
async function acceptIdentity(user: User, explicit = false, expectedEpoch = sessionEpoch()) {
  if (expectedEpoch !== sessionEpoch()) throw new Error("stale_session");
  if (explicit || isLocalSession() || storageItem("eut.finance.owner") !== user.id)
    expectedEpoch = advanceSessionEpoch();
  const current = () => expectedEpoch === sessionEpoch();
  if (!explicit && locallySignedOut()) throw new Error("locally_signed_out");
  if (storageItem("eut.finance.session")) {
    const { acceptFinanceLogin } = await import("@/features/finance/local/session");
    if (!current()) throw new Error("stale_session");
    await acceptFinanceLogin(user.id, explicit, current);
  } else {
    try {
      localStorage.setItem("eut.finance.owner", user.id);
      if (explicit) localStorage.removeItem("eut:local-signed-out");
    } catch {
      /* Online auth remains available when this browser refuses local storage. */
    }
  }
  if (!current()) throw new Error("stale_session");
  if (explicit && window.location.pathname === "/login") {
    const url = new URL(window.location.href);
    url.searchParams.delete("reauth");
    window.history.replaceState({}, "", url.pathname + url.search);
  }
  setLocalSession(false);
  setSessionHint(true);
}

// Session hint (NOT sensitive) in localStorage. The real session is an HttpOnly cookie (JS does not read it), so at
// boot there is no way to know whether there is a session without waiting for /me. This flag lets AuthGate paint
// the public LANDING immediately for the logged-out visitor (no blank shield behind /me,
// #T14) and, at the same time, NOT flash the landing to a returning logged-in user (then it waits for /me).
// Kept in sync with the /me result and with login/logout: best-effort, never blocks.
const SESSION_HINT_KEY = "eut:session";
export function hasSessionHint(): boolean {
  try {
    return localStorage.getItem(SESSION_HINT_KEY) === "1";
  } catch {
    return false;
  }
}
export function setSessionHint(present: boolean): void {
  try {
    if (present) localStorage.setItem(SESSION_HINT_KEY, "1");
    else localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    /* localStorage unavailable: no hint, falls back to the old behavior (shield) */
  }
}

// Identity the device's encrypted replica remembers. The app opens with it and /me confirms in the background: 401
// closes the session as before, and writing is still authorized by the server.
let rememberedUser: User | null = null;
export async function prepareRememberedUser(limitMs = 600): Promise<User | null> {
  if (!hasSessionHint() || locallySignedOut()) return null;
  const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), limitMs));
  rememberedUser = await Promise.race([restoreLocalAuth(), timeout]);
  return rememberedUser;
}
async function rememberFreshUser(user: User) {
  try {
    const { rememberTaskUser } = await import("@/features/tasks/local/runtime");
    await rememberTaskUser(user);
  } catch {
    /* Without a replica, the next boot waits for /me as before. */
  }
}

/** Current session. user=null when not authenticated (401 becomes null, not an error). */
export function useAuth() {
  return useQuery({
    queryKey: ME_KEY,
    networkMode: "always",
    retry: false,
    // Only the first creation of the query uses the remembered identity; logging out and back in waits for /me.
    initialData: () => {
      const user = rememberedUser;
      rememberedUser = null;
      return user ?? undefined;
    },
    initialDataUpdatedAt: 0,
    queryFn: async ({ signal }): Promise<User | null> => {
      const epoch = sessionEpoch();
      const current = () => !signal.aborted && epoch === sessionEpoch();
      if (locallySignedOut()) return null;
      if (!navigator.onLine) {
        const local = await restoreLocalAuth();
        if (local && current()) {
          setLocalSession(true);
          return local;
        }
      }
      try {
        const { user } = await api.get<{ user: User }>("/auth/me", {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        });
        if (!current()) throw new Error("stale_session");
        if (locallySignedOut()) return null;
        await acceptIdentity(user, false, epoch);
        rememberSessionOwner(user.id);
        void rememberFreshUser(user);
        return user;
      } catch (e) {
        if (!current()) throw e;
        const local = await restoreLocalAuth();
        if (local && current()) {
          setLocalSession(true);
          return local;
        }
        if (e instanceof ApiError && e.status === 401) {
          setSessionHint(false);
          return null;
        }
        throw e;
      }
    },
    staleTime: 5 * 60_000,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: Login) => api.post<{ user: User }>("/auth/login", body),
    onSuccess: async ({ user }, variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
      // Encryption (CHECKLIST_CIFRA PR1): unlocks the MK with the password the person just typed
      // (unlockWithPassword already checks enc_state and returns false for whoever never enabled encryption: the
      // overwhelming majority today, at no cost). A failure NEVER blocks login: the account already opened above;
      // only the encrypted content stays locked until unlocked again.
      void unlockWithPassword(variables.password);
    },
  });
}

export function useGoogleLogin() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: GoogleLogin) => api.post<{ user: User }>("/auth/google", body),
    onSuccess: async ({ user }, _variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      const path = window.location.pathname;
      // /native-auth stays: that is where the account returns to the app; switching to "/" started onboarding in
      // the browser.
      if (path !== "/" && path !== "/login" && path !== "/native-auth" && !isInvitePath(path))
        window.history.replaceState({}, "", "/");
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
    },
  });
}

/** iOS: the Apple sheet's identity token (appleSignIn.ts). With a password, links the account that has the address. */
export function useAppleLogin() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: AppleLogin) => api.post<{ user: User }>("/auth/apple", body),
    onSuccess: async ({ user }, variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
      if (variables.password) void unlockWithPassword(variables.password);
    },
  });
}

/** Web: the Apple sign-in waiting in its cookie joins the account that already has the address. */
export function useAppleLink() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (password: string) => api.post<{ user: User }>("/auth/apple/link", { password }),
    onSuccess: async ({ user }, password, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
      void unlockWithPassword(password);
    },
  });
}

export function useRegister() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: Register) => api.post<{ verification_required: true } | { user: User }>("/auth/register", body),
    onSuccess: async (result, variables, context) => {
      if (!("user" in result) || context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(result.user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, result.user);
      void unlockWithPassword(variables.password);
    },
  });
}

export function useSignupVerifyConfirm() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: SignupVerifyConfirm) => api.post<{ user: User }>("/auth/verify/signup/confirm", body),
    onSuccess: async ({ user }, _variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
    },
  });
}

/** Unlock by code after several wrong passwords: the code opens the session. */
export function useUnlockConfirm() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: (body: SignupVerifyConfirm) => api.post<{ user: User }>("/auth/unlock/confirm", body),
    onSuccess: async ({ user }, _variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
    },
  });
}

/** Always 200: an email is only sent if the account exists and is paused. */
export function useUnlockResend() {
  return useMutation({ mutationFn: (body: UnlockRequest) => api.post<{ ok: true }>("/auth/unlock/resend", body) });
}

/** Reset by code in the app (#82). The request always answers 200 (anti-enumeration). */
export function useResetCodeRequest() {
  return useMutation({ mutationFn: (body: ResetRequest) => api.post<{ ok: true }>("/auth/reset/code/request", body) });
}

/**
 * Checks the code without spending it and says whether the account has a master key (only opens with the recovery
 * code).
 */
export function useResetCodeKeys() {
  return useMutation({
    mutationFn: (body: ResetCodeKeys) => api.post<{ mk_wrapped_rc: string | null }>("/auth/reset/code/keys", body),
  });
}

/** Changes the password by code: other sessions drop and this device signs in with the new password. */
export function useResetCodeConfirm() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async () => {
      const epoch = advanceSessionEpoch();
      await qc.cancelQueries();
      return { epoch };
    },
    mutationFn: async (body: ResetCodeConfirm) => {
      await api.post<{ ok: true }>("/auth/reset/code/confirm", body);
      return api.get<{ user: User }>("/auth/me");
    },
    onSuccess: async ({ user }, variables, context) => {
      if (context?.epoch !== sessionEpoch()) return;
      await acceptIdentity(user, true, context.epoch);
      await qc.cancelQueries();
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      qc.setQueryData(ME_KEY, user);
      void unlockWithPassword(variables.password);
    },
  });
}

/**
 * Requests the reset link. The server ALWAYS answers 200 (anti-enumeration): success here means "request accepted",
 * never "the email exists".
 */
export function useResetRequest() {
  return useMutation({
    mutationFn: (body: ResetRequest) => api.post<{ ok: true }>("/auth/reset/request", body),
  });
}

/**
 * Confirms the new password with the link token. Does not open a session: the server drops all of the account's
 * sessions: the natural path afterwards is login.
 */
export function useResetConfirm() {
  return useMutation({
    mutationFn: (body: ResetConfirm) => api.post<{ ok: true }>("/auth/reset/confirm", body),
  });
}

/**
 * Slice A (CHECKLIST_CIFRA): fetches the mk_wrapped_rc envelope during reset, authenticated by the link TOKEN (the
 * person has no session). Only comes into play when /reset/confirm stopped with 422 keys_rewrap_required: the
 * account has a key and needs the recovery code to reopen the MK.
 */
export function useResetKeys() {
  return useMutation({
    mutationFn: (body: ResetKeys) => api.post<{ mk_wrapped_rc: string }>("/auth/reset/keys", body),
  });
}

export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation(
    preferenceMutationOptions(
      qc,
      "account-preferences",
      ME_KEY,
      (body: UpdateMe) => api.patch<{ user: User }>("/auth/me", body),
      ({ user }) => {
        if (qc.getQueryData<User>(ME_KEY)?.id !== user.id) return;
        qc.setQueryData(ME_KEY, user);
        // The device replica opens the app on the next boot with the remembered identity: without this it kept the
        // old language/theme and useSyncPreferences reapplied them over the new choice.
        void rememberFreshUser(user);
      },
    ),
  );
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: async () => {
      const epoch = advanceSessionEpoch(),
        owner = qc.getQueryData<User>(ME_KEY)?.id;
      const { lockFinanceSession } = await import("@/features/finance/local/session");
      const { closeTaskRuntimes } = await import("@/features/tasks/local/runtime");
      const { closeAgendaRuntimes } = await import("@/features/agenda/local/runtime");
      const { closeWritingRuntimes } = await import("@/features/writing/local/runtime");
      const { closeOrganizationRuntimes } = await import("@/features/organization/local/runtime");
      if (epoch !== sessionEpoch()) return;
      const { closeLibraryRuntimes } = await import("@/features/reading/libraryHooks");
      closeLibraryRuntimes();
      closeTaskRuntimes();
      closeAgendaRuntimes();
      closeWritingRuntimes();
      closeOrganizationRuntimes();
      await lockFinanceSession().catch(() => {});
      if (epoch !== sessionEpoch()) return;
      // Remove device alerts while this authenticated action still owns the session.
      // A mounted shell alone cannot observe logout reliably: it unmounts with the auth gate.
      const { cancelNativeRemindersOnSignOut } = await import("./nativeNotificationsBridge");
      await cancelNativeRemindersOnSignOut().catch(() => {});
      await (await import("./nativeWidgetPlugin")).clearNativeWidgets().catch(() => {});
      await (await import("./nativePurchases")).logOutNativePurchases(owner).catch(() => {});
      // Hide account data as soon as the local lock is saved, independently of HTTP.
      setLocalSession(false);
      setSessionHint(false);
      await qc.cancelQueries();
      window.history.replaceState({}, "", "/");
      qc.setQueryData(ME_KEY, null);
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      try {
        return await api.post<{ ok: true }>(
          "/auth/logout",
          {},
          { signal: AbortSignal.timeout(8_000), headers: owner ? { "X-Eutimea-Account": owner } : undefined },
        );
      } finally {
        // A late logout response cannot reset a later explicit login.
        if (epoch === sessionEpoch()) window.location.assign(`${window.location.origin}/`);
      }
    },
  });
}

/**
 * Changes the password while logged in (asks for the current one). The server drops the OTHER sessions: this
 * device's stays alive, so no need to log in again here.
 */
export function useChangePassword() {
  return useMutation({
    networkMode: "always",
    mutationFn: (body: ChangePassword) => api.post<{ ok: true }>("/auth/password", body),
  });
}

/** Ends the sessions of other devices; this one's continues. */
export function useLogoutOthers() {
  return useMutation({
    networkMode: "always",
    mutationFn: () => api.post<{ ok: true; ended: number }>("/auth/logout-others", {}),
  });
}

/** Deletes the account (LGPD): DELETE cascade scoped by user_id on the server + ends the session. */
export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: async (currentPassword?: string) => {
      const userId = qc.getQueryData<User>(ME_KEY)?.id;
      if (!userId) throw new ApiError(401, "unauthorized");
      const result = await api.del<{ ok: true; deleted_user_id: string }>(
        "/auth/me",
        { current_password: currentPassword },
        { headers: { "X-Eutimea-Account": userId } },
      );
      if (result.deleted_user_id !== userId) throw new ApiError(409, "account_mismatch");
      return { userId: result.deleted_user_id };
    },
    onSuccess: async ({ userId }) => {
      try {
        const [{ cancelNativeRemindersOnSignOut }, { clearNativeReminderLeads }] = await Promise.all([
          import("./nativeNotificationsBridge"),
          import("./nativeNotifications"),
        ]);
        await cancelNativeRemindersOnSignOut().catch(() => {});
        clearNativeReminderLeads(userId);
        (await import("./nativeNotifyPrefs")).clearNotifyPrefs(userId);
        await (await import("./nativeWidgetPlugin")).clearNativeWidgets().catch(() => {});
        await (await import("./nativePurchases")).logOutNativePurchases(userId).catch(() => {});
        if (userId) {
          const { deleteFinanceSession } = await import("@/features/finance/local/session");
          const { deleteTaskSession } = await import("@/features/tasks/local/session");
          const { deleteOnboardingDraft } = await import("@/features/onboarding/draft");
          const { purgeLocalReplicas } = await import("@/features/local/purge");
          clearFirstAction(userId);
          await Promise.all([
            deleteFinanceSession(userId),
            deleteTaskSession(userId),
            deleteOnboardingDraft(userId),
            purgeLocalReplicas(userId),
          ]);
        }
      } finally {
        if (qc.getQueryData<User>(ME_KEY)?.id === userId) {
          advanceSessionEpoch();
          setLocalSession(false);
          setSessionHint(false);
          await qc.cancelQueries();
          qc.setQueryData(ME_KEY, null);
          qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
        }
      }
    },
  });
}

/** (Re)sends the address confirmation email. */
export function useVerifyRequest() {
  return useMutation({
    networkMode: "always",
    mutationFn: () => api.post<{ ok: true; already?: boolean }>("/auth/verify/request", {}),
  });
}

/** Confirms the email with the link token (/verify-email#token=...). */
export function useVerifyConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: VerifyConfirm) => api.post<{ ok: true }>("/auth/verify/confirm", body),
    // without this the cached /me keeps saying email_verified=false: the person confirms, returns to the app and
    // the "confirm your email" banner is still there, asking for F5 to disappear.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ME_KEY }),
  });
}

/** Downloads the user's data as JSON (LGPD). Fetches the export and fires the download in the browser. */
export function useExportData() {
  return useMutation({
    networkMode: "always",
    mutationFn: async () => {
      const data = await api.get<Record<string, unknown>>("/auth/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      await saveDownload(blob, "eutimea-export.json");
    },
  });
}

export function useSignupResend() {
  return useMutation({ mutationFn: (body: Login) => api.post<{ ok: true }>("/auth/verify/signup/resend", body) });
}

export async function acceptNativeSession() {
  const { user } = await api.get<{ user: User }>("/auth/me");
  await acceptIdentity(user, true);
  return user;
}
