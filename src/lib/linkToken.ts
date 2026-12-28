/**
 * Token of a link sent by email (reset password, confirm email). It comes in the fragment (`#token=`), which the
 * browser sends neither to the server nor in the Referer: it does not show up in request logs. Old links with
 * `?token=` remain valid until they expire.
 */
export function readLinkToken(): string {
  return (
    new URLSearchParams(window.location.hash.slice(1)).get("token") ??
    new URLSearchParams(window.location.search).get("token") ??
    ""
  );
}
