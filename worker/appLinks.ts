// worker/appLinks.ts: Universal Links (iOS) and App Links (Android) for invitations only (#87). Served by the
// Worker, like security.txt: a dot folder in public/ makes the assets layer respond 500. Email verification and
// reset still go by code, with no link to the app.
import type { Env } from "./env";

const IOS_BUNDLE_ID = "com.eutimea.app";
const ANDROID_PACKAGE = "com.eutimea";
const INVITE_PATHS = ["/invite/*", "/friend/*"];

/** apple-app-site-association. The Team ID comes from the secret Sign in with Apple already uses. */
export function appleAppSiteAssociation(env: Pick<Env, "APPLE_TEAM_ID">) {
  const team = env.APPLE_TEAM_ID?.trim();
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) return null;
  const appID = `${team}.${IOS_BUNDLE_ID}`;
  return {
    applinks: {
      apps: [],
      // appIDs/components (iOS 13+) and appID/paths (previous format) describe the same invitation.
      details: [
        { appIDs: [appID], components: INVITE_PATHS.map((path) => ({ "/": path })), appID, paths: INVITE_PATHS },
      ],
    },
  };
}

/**
 * assetlinks.json with the SHA-256 of the Play signing certificate (App signing). Without the values (the manager
 * fills in ANDROID_APP_SIGNING_SHA256), responds 404 instead of publishing a placeholder: Android treats the link
 * as unverified and the invitation opens in the browser.
 */
export function androidAssetLinks(env: Pick<Env, "ANDROID_APP_SIGNING_SHA256">) {
  const fingerprints = (env.ANDROID_APP_SIGNING_SHA256 ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  if (!fingerprints.length || !fingerprints.every((value) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value)))
    return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
    },
  ];
}
