/** Pergunta à réplica se a fonte é dela. Uma réplica que não abriu (IndexedDB indisponível, chave
 *  ilegível) lança erro em vez de responder; nesse caso a fonte é tratada como não local e a escrita
 *  segue pela API, como quando não existe réplica. Sem isso, uma réplica quebrada derrubava escritas
 *  de fontes que nem são dela, porque os chamadores consultam várias réplicas em sequência. */
export async function ownsSource(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    return false;
  }
}
