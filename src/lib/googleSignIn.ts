// src/lib/googleSignIn.ts — Google sign-in inside the app, through the system account picker
// (Credential Manager on Android, the Google sheet on iOS). No browser and no Custom Tab: the ID
// token goes to /api/auth/google, the same route the web uses.
import { Capacitor } from "@capacitor/core";

// Public client IDs. On Android the web client is the `serverClientId`, so the token carries the
// web audience the Worker already accepts. iOS needs its own client (and its reversed ID as a URL
// scheme in Info.plist); without it the button stays hidden on iOS.
const WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const IOS_CLIENT_ID = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID;

export function nativeGoogleAvailable(): boolean {
  if (!Capacitor.isNativePlatform() || !WEB_CLIENT_ID) return false;
  const platform = Capacitor.getPlatform();
  return platform === "android" || (platform === "ios" && Boolean(IOS_CLIENT_ID));
}

let ready: Promise<typeof import("@capgo/capacitor-social-login").SocialLogin> | null = null;
function socialLogin() {
  ready ??= import("@capgo/capacitor-social-login")
    .then(async ({ SocialLogin }) => {
      await SocialLogin.initialize({
        google: {
          webClientId: WEB_CLIENT_ID,
          iOSClientId: IOS_CLIENT_ID,
          iOSServerClientId: WEB_CLIENT_ID,
          mode: "online",
        },
      });
      return SocialLogin;
    })
    .catch((error: unknown) => {
      ready = null;
      throw error;
    });
  return ready;
}

/** Opens the account picker and returns the Google ID token. */
export async function nativeGoogleCredential(): Promise<string> {
  const plugin = await socialLogin();
  // No `scopes`: the plugin already asks for email, profile and openid. On Android it refuses the sign-in when the
  // option is present and MainActivity does not implement its interface.
  const response = await plugin.login({ provider: "google", options: {} });
  const result = response.result;
  if (result.responseType !== "online" || !result.idToken) throw new Error("google_no_id_token");
  return result.idToken;
}

/** Google's own number for the refusal ("[28444]", "[16]"), the only clue to what went wrong on a phone. */
export function googleErrorCode(error: unknown): string | null {
  return (error instanceof Error && /\[(\d+)\]/.exec(error.message)?.[1]) || null;
}

/** True when the person closed the picker: nothing to report. */
export function googleCanceled(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: string }).code;
  return code === "USER_CANCELLED" || /cancel/i.test(error.message);
}
