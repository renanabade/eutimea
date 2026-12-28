// Language catalog: a stuck first attempt (service worker or network) does not hold the opening for 15 s or fall
// back to English; the new attempt goes straight to the network and the requested language arrives.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FRESH_PARAM, LOCALE_ATTEMPT_TIMEOUTS_MS, fetchLocaleJson } from "../src/i18n/fetchLocale";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const pt = { "common.close": "Fechar" };
const hanging = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

it("stuck first attempt: recovers on the second, straight to the network, well before 15 s", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return calls.length === 1 ? hanging(url, init) : Response.json(pt);
  });
  let done = false;
  const result = fetchLocaleJson("/assets/common-abc.json", fetcher).then((value) => {
    done = true;
    return value;
  });
  await vi.advanceTimersByTimeAsync(LOCALE_ATTEMPT_TIMEOUTS_MS[0] - 1);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual(pt);
  expect(LOCALE_ATTEMPT_TIMEOUTS_MS[0]).toBeLessThanOrEqual(3000);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.init?.signal?.aborted).toBe(true);
  expect(calls[1]!.url).toMatch(new RegExp(`^/assets/common-abc\\.json\\?${FRESH_PARAM}=\\d+$`));
  expect(calls[1]!.init?.cache).toBe("reload");
});

it("a transient error (503) retries right away, without waiting for a timeout", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(Response.json(pt));
  await expect(fetchLocaleJson("/assets/common-abc.json", fetcher)).resolves.toEqual(pt);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("only gives up after both attempts, and within a few seconds", async () => {
  const fetcher = vi.fn(hanging);
  const result = fetchLocaleJson("/assets/common-abc.json", fetcher);
  const settled = expect(result).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(LOCALE_ATTEMPT_TIMEOUTS_MS[0] + LOCALE_ATTEMPT_TIMEOUTS_MS[1]);
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(LOCALE_ATTEMPT_TIMEOUTS_MS[0] + LOCALE_ATTEMPT_TIMEOUTS_MS[1]).toBeLessThan(15_000);
});
