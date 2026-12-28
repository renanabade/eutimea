import { clearFirstAction } from "./firstAction";
import { saveDownload } from "./download";
// src/lib/auth.ts — estado de auth via TanStack Query sobre /api/auth/*.
// O boot anti-flash do gate (CONTRACTS §11) é tratado mostrando um escudo enquanto /me resolve.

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

// Indício de sessão (NÃO-sensível) em localStorage. A sessão real é cookie HttpOnly (o JS não
// lê), então no boot não dá pra saber se há sessão sem esperar o /me. Este flag deixa o AuthGate
// pintar a LANDING pública na hora pro visitante deslogado (sem escudo em branco atrás do /me,
// #T14) e, ao mesmo tempo, NÃO piscar a landing pro usuário logado que volta (aí espera o /me).
// Mantido em sincronia com o resultado do /me e com login/logout — best-effort, nunca trava.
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
    /* localStorage indisponível: sem indício, cai no comportamento antigo (escudo) */
  }
}

// Identidade que a réplica cifrada do aparelho lembra. O app abre com ela e o /me confirma em
// segundo plano: 401 fecha a sessão como antes, e a escrita continua autorizada pelo servidor.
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
    /* Sem réplica, o próximo boot espera o /me como antes. */
  }
}

/** Sessão atual. user=null quando não autenticado (401 vira null, não erro). */
export function useAuth() {
  return useQuery({
    queryKey: ME_KEY,
    networkMode: "always",
    retry: false,
    // Só a primeira criação da consulta usa a identidade lembrada; sair e entrar de novo espera o /me.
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
      // Cifra (CHECKLIST_CIFRA PR1): destranca a MK com a senha que a pessoa acabou de digitar
      // (unlockWithPassword já checa enc_state e devolve false pra quem nunca ativou cifra — a
      // esmagadora maioria hoje, sem custo nenhum). Falha NUNCA bloqueia o login: a conta já
      // abriu acima; só o conteúdo cifrado é que fica travado até destravar de novo.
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
      // /native-auth fica: é dali que a conta volta pro app; trocar por "/" começava o onboarding no navegador.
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

/** Desbloqueio por código depois de várias senhas erradas: o código abre a sessão. */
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

/** Sempre 200: só sai e-mail se a conta existe e está pausada. */
export function useUnlockResend() {
  return useMutation({ mutationFn: (body: UnlockRequest) => api.post<{ ok: true }>("/auth/unlock/resend", body) });
}

/** Reset por código no app (#82). O pedido responde 200 sempre (anti-enumeração). */
export function useResetCodeRequest() {
  return useMutation({ mutationFn: (body: ResetRequest) => api.post<{ ok: true }>("/auth/reset/code/request", body) });
}

/** Confere o código sem gastá-lo e diz se a conta tem chave mestra (só abre com o código de recuperação). */
export function useResetCodeKeys() {
  return useMutation({
    mutationFn: (body: ResetCodeKeys) => api.post<{ mk_wrapped_rc: string | null }>("/auth/reset/code/keys", body),
  });
}

/** Troca a senha pelo código: as outras sessões caem e este aparelho entra com a senha nova. */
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

/** Pede o link de reset. O server responde 200 SEMPRE (anti-enumeração) — sucesso aqui
 *  significa "pedido aceito", nunca "o e-mail existe". */
export function useResetRequest() {
  return useMutation({
    mutationFn: (body: ResetRequest) => api.post<{ ok: true }>("/auth/reset/request", body),
  });
}

/** Confirma a senha nova com o token do link. Não abre sessão: o server derruba todas
 *  as sessões da conta — o caminho natural depois é o login. */
export function useResetConfirm() {
  return useMutation({
    mutationFn: (body: ResetConfirm) => api.post<{ ok: true }>("/auth/reset/confirm", body),
  });
}

/** Fatia A (CHECKLIST_CIFRA): busca o envelope mk_wrapped_rc durante o reset, autenticado pelo
 *  TOKEN do link (a pessoa não tem sessão). Só entra em jogo quando /reset/confirm barrou em 422
 *  keys_rewrap_required — a conta tem chave e precisa do recovery code pra reabrir a MK. */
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
        // A réplica do aparelho abre o app no próximo boot com a identidade lembrada: sem isto ela
        // guardava o idioma/tema antigo e useSyncPreferences os reaplicava por cima da escolha nova.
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

/** Troca a senha estando logado (pede a atual). O server derruba as OUTRAS sessões — a deste
 *  dispositivo continua viva, então não precisa relogar aqui. */
export function useChangePassword() {
  return useMutation({
    networkMode: "always",
    mutationFn: (body: ChangePassword) => api.post<{ ok: true }>("/auth/password", body),
  });
}

/** Encerra as sessões dos outros aparelhos; a deste continua. */
export function useLogoutOthers() {
  return useMutation({
    networkMode: "always",
    mutationFn: () => api.post<{ ok: true; ended: number }>("/auth/logout-others", {}),
  });
}

/** Apaga a conta (LGPD): DELETE cascade escopado por user_id no server + encerra a sessão. */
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

/** (Re)envia o e-mail de confirmação de endereço. */
export function useVerifyRequest() {
  return useMutation({
    networkMode: "always",
    mutationFn: () => api.post<{ ok: true; already?: boolean }>("/auth/verify/request", {}),
  });
}

/** Confirma o e-mail com o token do link (/verify-email#token=...). */
export function useVerifyConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: VerifyConfirm) => api.post<{ ok: true }>("/auth/verify/confirm", body),
    // sem isto o /me em cache segue dizendo email_verified=false: a pessoa confirma, volta pro app
    // e a faixa "confirme seu e-mail" continua lá, pedindo F5 pra sumir.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ME_KEY }),
  });
}

/** Baixa os dados do usuário como JSON (LGPD). Busca o export e dispara o download no navegador. */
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
