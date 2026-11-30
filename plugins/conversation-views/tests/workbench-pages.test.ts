import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import type { PluginUiDescriptor } from "@yomni/contracts";

const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as any[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] =
          typeof value === "function" ? value(hooks.values[index]) : value;
      },
    ];
  },
  useCallback: (callback: unknown) => callback,
}));
vi.mock("@yomni/ui-runtime", () => ({ PageTransition: "page-transition" }));
import {
  AUTOMATION_OVERVIEW_PAGE,
  WorkbenchPages,
  workbenchPageTarget,
} from "../ui/app/workbench-pages";

const base = {
  workbench: "home",
  settings: null,
  settingsPage: "",
  settingsPresentation: "page" as const,
};
const descriptor = (id: string, owner = "source") =>
  ({
    id,
    owner,
    slot: "yomni.ui.workbench",
  }) as PluginUiDescriptor;
const home = createElement("panel-dock", null, createElement("chat"));
function render(
  pageKey: string,
  page: unknown = null,
  scopeKey = "account/project/mode",
  modal: unknown = null,
) {
  hooks.cursor = 0;
  const tree = WorkbenchPages({
    scopeKey,
    pageKey,
    page: page as any,
    modal: modal as any,
    children: home,
  });
  const [native, transition, dialog] = tree.props.children;
  return { native, transition, dialog };
}
beforeEach(() => {
  hooks.values = [];
});

it("routes all primary pages through stable keys while modal settings preserve the underlying page", () => {
  expect(workbenchPageTarget(base)).toEqual({ kind: "home", key: "home" });
  const plugins = workbenchPageTarget({ ...base, workbench: "plugins" });
  expect(plugins.kind).toBe("plugins");
  expect(workbenchPageTarget({ ...base, workbench: "connectors" }).kind).toBe(
    "connectors",
  );
  expect(
    workbenchPageTarget({ ...base, workbench: "plugins", resource: "details" })
      .key,
  ).not.toBe(plugins.key);
  const settings = workbenchPageTarget({ ...base, settings: "general" });
  expect(settings.kind).toBe("settings");
  expect(workbenchPageTarget({ ...base, settings: "theme" }).key).toBe(
    settings.key,
  );
  expect(
    workbenchPageTarget({
      ...base,
      settings: "general",
      settingsPage: "advanced",
    }).key,
  ).not.toBe(settings.key);
  expect(
    workbenchPageTarget({
      ...base,
      settings: "general",
      sessionId: "other-session",
    }).key,
  ).not.toBe(settings.key);
  expect(
    workbenchPageTarget({
      ...base,
      workbench: "plugins",
      settings: "theme",
      settingsPresentation: "modal",
    }),
  ).toEqual(plugins);
  const dynamic = workbenchPageTarget({
    ...base,
    descriptor: descriptor("custom"),
  });
  expect(dynamic.kind).toBe("workbench");
  expect(
    workbenchPageTarget({
      ...base,
      descriptor: descriptor("custom", "replacement"),
    }).key,
  ).not.toBe(dynamic.key);
  expect(
    workbenchPageTarget({
      ...base,
      descriptor: descriptor("custom"),
      resource: "item",
    }).key,
  ).not.toBe(dynamic.key);
  expect(
    workbenchPageTarget({
      ...base,
      descriptor: {
        ...descriptor("conversation"),
        conversationView: { placement: "workbench" },
      } as PluginUiDescriptor,
    }).kind,
  ).toBe("home");
});

it("opens the automation overview as a native page independent of the selected chat", () => {
  const overview = { ...base, workbench: AUTOMATION_OVERVIEW_PAGE };
  const target = workbenchPageTarget(overview);
  expect(target).toEqual({
    kind: AUTOMATION_OVERVIEW_PAGE,
    key: AUTOMATION_OVERVIEW_PAGE,
  });
  expect(
    workbenchPageTarget({ ...overview, sessionId: "different-chat" }),
  ).toEqual(target);
  expect(workbenchPageTarget({ ...overview, settings: "general" }).kind).toBe(
    "settings",
  );
  expect(
    workbenchPageTarget({
      ...overview,
      settings: "general",
      settingsPresentation: "modal",
    }),
  ).toEqual(target);
});

it("keeps the one native chat visible until the requested primary page commits", () => {
  let result = render("home");
  expect(result.native.props.hidden).toBeFalsy();
  expect(result.native.props.children).toBe(home);
  expect(result.transition.props.children).toBeNull();
  const pluginPage = createElement("plugin-settings");
  result = render("plugins", pluginPage);
  expect(result.native.props.hidden).toBeFalsy();
  expect(result.native.props.children).toBe(home);
  expect(result.transition.props.children).toBe(pluginPage);
  result.transition.props.onVisibleChange("plugins");
  result = render("plugins", pluginPage);
  expect(result.native.props.hidden).toBe(true);
  result = render("home");
  expect(result.native.props.hidden).toBe(true);
  expect(result.transition.props.children).toBeNull();
  result.transition.props.onVisibleChange("home");
  result = render("home");
  expect(result.native.props.hidden).toBeFalsy();
  expect(result.native.props.children).toBe(home);
});

it("leaves modal settings outside page preparation and scopes committed visibility", () => {
  const modal = createElement("settings-dialog");
  let result = render("home", null, "account/project/mode", modal);
  expect(result.native.props.hidden).toBeFalsy();
  expect(result.transition.props.children).toBeNull();
  expect(result.dialog).toBe(modal);
  const oldScopeCommit = result.transition.props.onVisibleChange;
  result = render(
    "plugins",
    createElement("plugins"),
    "other-account/project/mode",
  );
  expect(result.transition.props.scopeKey).toBe("other-account/project/mode");
  expect(result.native.props.hidden).toBe(true);
  result = render("home", null, "other-account/other-project/other-mode");
  expect(result.native.props.hidden).toBeFalsy();
  oldScopeCommit("plugins");
  result = render("home", null, "other-account/other-project/other-mode");
  expect(result.native.props.hidden).toBeFalsy();
});
