import { beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { PluginSlotItem } from "@yomni/contracts";

const runtime = vi.hoisted(() => ({
  state: undefined as any,
  cleanup: undefined as (() => void) | undefined,
  reports: [] as { pending: boolean; error?: unknown }[],
  render: vi.fn(),
  request: undefined as ((request: { operation: string }) => Promise<unknown>) | undefined,
  call: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useContext: () => ({
    update: (_: object, pending: boolean, error?: unknown) =>
      runtime.reports.push({ pending, error }),
    remove: vi.fn(),
  }),
  useLayoutEffect: (run: () => (() => void) | undefined) => {
    runtime.cleanup?.();
    runtime.cleanup = run();
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@yomni/plugin-sdk/slots", () => ({
  createSlotsApi: (request: typeof runtime.request) => {
    runtime.request = request;
    return {};
  },
}));
vi.mock("@yomni/plugin-sdk/slot-react", () => ({
  useSlots: () => runtime.state,
}));
vi.mock("@yomni/plugin-sdk/application-clients", () => ({
  observePluginChanges: () => () => {},
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({ ui: { slotCall: runtime.call } }),
}));
vi.mock("../src/contribution-platform", () => ({
  loadContributionComponent: vi.fn(),
}));
vi.mock("../src/page-transition", () => ({
  usePagePreparation: (pending: boolean, error?: unknown) =>
    runtime.reports.push({ pending, error }),
}));
import {
  ApplicationContribution,
  useApplicationContributions,
} from "../src/ApplicationContribution";

const contribution = (handle: string): PluginSlotItem => ({
  id: "fixture",
  owner: "fixture",
  handle,
  content: {},
});
function renderPrepared(element: ReactElement<any>) {
  return (element.type as (props: any) => unknown)(element.props);
}
beforeEach(() => {
  runtime.cleanup?.();
  runtime.cleanup = undefined;
  runtime.reports = [];
  runtime.render.mockReset().mockReturnValue(null);
  runtime.call.mockReset();
  runtime.state = {
    ready: true,
    contributions: [contribution("one")],
    diagnostics: [],
    error: "",
    render: runtime.render,
  };
});

it("retries a slot mount when the owner is temporarily unavailable", async () => {
  vi.useFakeTimers();
  try {
    runtime.call.mockRejectedValueOnce(new Error("Slot unavailable")).mockResolvedValueOnce("mounted");
    useApplicationContributions({ slot: "fixture.body" });
    const mounted = runtime.request!({ operation: "mount" });
    await vi.runAllTimersAsync();
    expect(await mounted).toBe("mounted");
    expect(runtime.call).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a refused mount and does not retry a slot action", async () => {
  useApplicationContributions({ slot: "fixture.body" });
  runtime.call.mockRejectedValueOnce(new Error("Permission denied"));
  await expect(runtime.request!({ operation: "mount" })).rejects.toThrow("Permission denied");
  runtime.call.mockRejectedValueOnce(new Error("Slot unavailable"));
  await expect(runtime.request!({ operation: "invoke" })).rejects.toThrow("Slot unavailable");
  expect(runtime.call).toHaveBeenCalledTimes(2);
});

it("keeps the candidate pending after metadata arrives until the actual render commits preparation", () => {
  const state = useApplicationContributions({ slot: "fixture.body" });
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error: undefined });
  const content = state.render();
  renderPrepared(content);
  expect(runtime.reports.at(-1)).toEqual({ pending: true, error: undefined });
  const lifecycle = runtime.render.mock.calls.at(-1)![2];
  lifecycle.onPreparation(false);
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error: undefined });
  expect(runtime.render.mock.calls.at(-1)![0]).toEqual(
    runtime.state.contributions,
  );
});

it("reports both metadata failures and selected module failures to the page preparation scope", () => {
  runtime.state.ready = false;
  runtime.state.error = "catalog failed";
  useApplicationContributions({ slot: "fixture.body" });
  expect(runtime.reports.at(-1)).toEqual({
    pending: true,
    error: "catalog failed",
  });

  runtime.state.ready = true;
  runtime.state.error = "";
  const state = useApplicationContributions({ slot: "fixture.body" });
  const content = state.render();
  renderPrepared(content);
  const error = new Error("component failed");
  runtime.render.mock.calls.at(-1)![2].onPreparation(false, error);
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error });
});

it("allows a resolved empty contribution to commit its fallback and does not block inactive positions", () => {
  runtime.state.contributions = [];
  const element = ApplicationContribution({
    slot: "fixture.empty",
    fallback: "empty",
  });
  expect(element.props.children).toBe("empty");
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error: undefined });
  runtime.state.ready = false;
  useApplicationContributions({ slot: "fixture.empty", active: false });
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error: undefined });
});

it("requires preparation again for another selection or scope while keeping the render-time selection exact", () => {
  let state = useApplicationContributions({
    slot: "fixture.body",
    context: { projectId: "a" },
  });
  let content = state.render();
  renderPrepared(content);
  const first = runtime.render.mock.calls.at(-1)![2];
  first.onPreparation(false);
  expect(runtime.reports.at(-1)!.pending).toBe(false);

  const selected = contribution("two");
  runtime.state.contributions = [contribution("one"), selected];
  state = useApplicationContributions({
    slot: "fixture.body",
    context: { projectId: "a" },
  });
  content = state.render([selected]);
  renderPrepared(content);
  expect(runtime.reports.at(-1)!.pending).toBe(true);
  first.onPreparation(false, new Error("Stale selection"));
  expect(runtime.reports.at(-1)).toEqual({ pending: true, error: undefined });
  expect(runtime.render.mock.calls.at(-1)![0]).toEqual([selected]);
  runtime.render.mock.calls.at(-1)![2].onPreparation(false);

  state = useApplicationContributions({
    slot: "fixture.body",
    context: { projectId: "b" },
  });
  renderPrepared(state.render([selected]));
  expect(runtime.reports.at(-1)!.pending).toBe(true);
});
