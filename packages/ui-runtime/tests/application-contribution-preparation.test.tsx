import { beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { PluginSlotItem } from "@anypal/contracts";

const runtime = vi.hoisted(() => ({
  state: undefined as any,
  preparation: undefined as any,
  reports: [] as { pending: boolean; error?: unknown }[],
  render: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useCallback: (callback: unknown) => callback,
  useState: () => [
    runtime.preparation,
    (value: any) => {
      runtime.preparation =
        typeof value === "function" ? value(runtime.preparation) : value;
    },
  ],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@anypal/plugin-sdk/slots", () => ({ createSlotsApi: () => ({}) }));
vi.mock("@anypal/plugin-sdk/slot-react", () => ({
  useSlots: () => runtime.state,
}));
vi.mock("@anypal/plugin-sdk/application-clients", () => ({
  observePluginChanges: () => () => {},
}));
vi.mock("@anypal/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({}),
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
  runtime.preparation = undefined;
  runtime.reports = [];
  runtime.render.mockReset().mockReturnValue(null);
  runtime.state = {
    ready: true,
    contributions: [contribution("one")],
    diagnostics: [],
    error: "",
    render: runtime.render,
  };
});

it("keeps the candidate pending after metadata arrives until the actual render commits preparation", () => {
  const state = useApplicationContributions({ slot: "fixture.body" });
  expect(runtime.reports.at(-1)).toEqual({ pending: false, error: undefined });
  const content = state.render();
  renderPrepared(content);
  expect(runtime.reports.at(-1)).toEqual({ pending: true, error: undefined });
  const lifecycle = runtime.render.mock.calls.at(-1)![2];
  lifecycle.onPreparation(false);
  renderPrepared(content);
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
  renderPrepared(content);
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
  runtime.render.mock.calls.at(-1)![2].onPreparation(false);
  renderPrepared(content);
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
  expect(runtime.render.mock.calls.at(-1)![0]).toEqual([selected]);
  runtime.render.mock.calls.at(-1)![2].onPreparation(false);
  renderPrepared(content);

  state = useApplicationContributions({
    slot: "fixture.body",
    context: { projectId: "b" },
  });
  renderPrepared(state.render([selected]));
  expect(runtime.reports.at(-1)!.pending).toBe(true);
});
