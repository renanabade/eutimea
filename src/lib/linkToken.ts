/** Token de um link enviado por e-mail (redefinir senha, confirmar e-mail). Vem no fragmento
 *  (`#token=`), que o navegador não envia ao servidor nem no Referer: não aparece em log de
 *  requisição. Links antigos com `?token=` continuam valendo até expirar. */
export function readLinkToken(): string {
  return (
    new URLSearchParams(window.location.hash.slice(1)).get("token") ??
    new URLSearchParams(window.location.search).get("token") ??
    ""
  );
}
