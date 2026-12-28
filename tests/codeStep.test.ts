// @vitest-environment happy-dom
// tests/codeStep.test.ts — the six-digit code step (#81): pasting the whole code works and
// "Resend" only frees up after the shared wait.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CodeStep } from "../src/features/auth/CodeStep";
import { AUTH_CODE_RESEND_MS } from "../shared/authCodes";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let root: Root, host: HTMLDivElement;
const onSubmit = vi.fn(),
  onResend = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  onSubmit.mockReset();
  onResend.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(CodeStep, {
        lead: "lead",
        busy: false,
        error: null,
        onSubmit,
        onResend,
        resendNotice: "sent",
        onBack: () => {},
        backLabel: "back",
      }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const input = () => host.querySelector("input")!;
const buttons = () => [...host.querySelectorAll("button")];

it("pasting the whole code fills it and submits only the digits", async () => {
  const paste = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  paste.clipboardData = { getData: () => "Seu código: 123 456" };
  await act(async () => {
    input().dispatchEvent(paste);
  });
  expect(input().value).toBe("123456");
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(onSubmit).toHaveBeenCalledWith("123456");
});

it("resend waits for the shared interval and starts the wait again", async () => {
  const resend = () => buttons().find((button) => button.textContent?.startsWith("auth.resend"))!;
  expect(resend().disabled).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AUTH_CODE_RESEND_MS + 1000);
  });
  expect(resend().disabled).toBe(false);
  await act(async () => {
    resend().click();
  });
  expect(onResend).toHaveBeenCalledTimes(1);
  expect(resend().disabled).toBe(true);
});
