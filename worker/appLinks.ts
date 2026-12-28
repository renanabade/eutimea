// worker/appLinks.ts — Universal Links (iOS) e App Links (Android) só para convites (#87).
// Servidos pelo Worker, como o security.txt: pasta com ponto em public/ faz a camada de assets
// responder 500. Verificação de e-mail e reset seguem por código, sem link para o app.
import type { Env } from "./env";

const IOS_BUNDLE_ID = "com.eutimea.app";
const ANDROID_PACKAGE = "com.eutimea";
const INVITE_PATHS = ["/invite/*", "/friend/*"];

/** apple-app-site-association. O Team ID vem do segredo que o Sign in with Apple já usa. */
export function appleAppSiteAssociation(env: Pick<Env, "APPLE_TEAM_ID">) {
  const team = env.APPLE_TEAM_ID?.trim();
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) return null;
  const appID = `${team}.${IOS_BUNDLE_ID}`;
  return {
    applinks: {
      apps: [],
      // appIDs/components (iOS 13+) e appID/paths (formato anterior) descrevem o mesmo convite.
      details: [
        { appIDs: [appID], components: INVITE_PATHS.map((path) => ({ "/": path })), appID, paths: INVITE_PATHS },
      ],
    },
  };
}

/** assetlinks.json com os SHA-256 do certificado de assinatura do Play (App signing). Sem os
 *  valores (o manager preenche ANDROID_APP_SIGNING_SHA256), responde 404 em vez de publicar um
 *  marcador: o Android trata o link como não verificado e o convite abre no navegador. */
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
