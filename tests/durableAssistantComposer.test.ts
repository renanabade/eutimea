import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const queryState = vi.hoisted(() => ({ isLoading: false, isError: false, isFetching: false }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { runs: [] }, ...queryState, refetch: async () => undefined }),
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
}));
vi.mock("../src/lib/store", () => ({
  useUIStore: { getState: () => ({ watchAssistantConversation: () => undefined }) },
}));
vi.mock("../src/features/assistant/assistantRuntime", () => ({
  useAssistantRuntime: () => ({
    state: { activeId: null, drafts: {}, messages: {} },
    runtime: { ownerId: "synthetic", setDraft: () => undefined, refreshList: async () => undefined },
  }),
}));

let DurableAssistantPanel: typeof import("../src/features/assistant/DurableAssistantPanel").DurableAssistantPanel;

beforeAll(async () => {
  ({ DurableAssistantPanel } = await import("../src/features/assistant/DurableAssistantPanel"));
});

beforeEach(() => Object.assign(queryState, { isLoading: false, isError: false, isFetching: false }));

it("uses one chat-style composer without a manual authorization selector", () => {
  const html = renderToStaticMarkup(createElement(DurableAssistantPanel));

  expect(html).not.toContain("<select");
  expect(html).toContain('aria-label="assistant.run.attach"');
  expect(html).toContain('aria-label="assistant.run.send"');
  expect(html).toContain('placeholder="assistant.placeholder"');
});

it("shows a retry when conversation runs fail to load instead of an empty welcome", () => {
  queryState.isError = true;
  const html = renderToStaticMarkup(createElement(DurableAssistantPanel));
  expect(html).toContain('role="alert"');
  expect(html).toContain("assistant.conversations.reload");
  expect(html).not.toContain("assistant.welcome");
  expect(html).toContain('aria-label="assistant.run.attach"');
});

it("announces loading without presenting an existing conversation as empty", () => {
  queryState.isLoading = true;
  const html = renderToStaticMarkup(createElement(DurableAssistantPanel));
  expect(html).toContain('role="status"');
  expect(html).toContain("common.loading");
  expect(html).not.toContain("assistant.welcome");
});
