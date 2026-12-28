import { QueryClient, MutationObserver, onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { preferenceMutationOptions } from "../src/lib/preferenceMutation";
import { advanceSessionEpoch } from "../src/lib/sessionEpoch";

const identity = ["auth", "me"] as const;
const resultKey = ["preference-result"] as const;
function setup(save: (value: string) => Promise<string>) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(identity, { id: "account-a" });
  const options = preferenceMutationOptions(client, "preferences", resultKey, save, (value) =>
    client.setQueryData(resultKey, value),
  );
  return { client, observer: () => new MutationObserver(client, options) };
}
afterEach(() => {
  onlineManager.setOnline(true);
  advanceSessionEpoch();
});

it("serializes changes across observers and keeps the last confirmed choice", async () => {
  let release!: (value: string) => void;
  const save = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    )
    .mockImplementationOnce(async (value) => value);
  const { client, observer } = setup(save);
  const first = observer().mutate("first");
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const second = observer().mutate("second");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(save).toHaveBeenCalledTimes(1);
  release("first");
  await Promise.all([first, second]);
  expect(client.getQueryData(resultKey)).toBe("second");
});

it("does not publish a late response into another account", async () => {
  let release!: (value: string) => void;
  const { client, observer } = setup(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = observer().mutate("private");
  const failure = expect(pending).rejects.toThrow("stale_session");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  client.setQueryData(identity, { id: "account-b" });
  release("private");
  await failure;
  expect(client.getQueryData(resultKey)).toBeUndefined();
});

it("rejects a queued write after sign-out even if the same account returns", async () => {
  const save = vi.fn(async (value) => value);
  const { observer } = setup(save);
  advanceSessionEpoch();
  await expect(observer().mutate("stale")).rejects.toThrow("stale_session");
  expect(save).not.toHaveBeenCalled();
});

it("reports offline failure immediately instead of silently pausing the mutation", async () => {
  onlineManager.setOnline(false);
  const save = vi.fn(async () => {
    throw new Error("offline");
  });
  const { observer, client } = setup(save);
  await expect(observer().mutate("unsaved")).rejects.toThrow("offline");
  expect(save).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(resultKey)).toBeUndefined();
});
