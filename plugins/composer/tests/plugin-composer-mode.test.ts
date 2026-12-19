import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  PluginUiDescriptor,
  PluginUiContribution,
} from "@yomni/contracts";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { composerInputs } from "../ui/features/chat/composer-inputs";
import { usePluginComposerModes } from "../ui/features/chat/usePluginComposerModes";

const ui = vi.hoisted(() => ({
  locale: "en",
  descriptors: [] as PluginUiDescriptor[],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: ui.locale } }),
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({}),
}));
vi.mock("@yomni/ui-runtime", () => ({
  useUiSlotDirectory: () => ui.descriptors,
  usePluginUi: () => ({
    projectId: "project",
    sessionId: "",
    descriptors: ui.descriptors,
    revisions: {},
  }),
}));

it("exposes a project composer mode before a conversation exists and revokes it with its owner", async () => {
  let available = true;
  let enabled = false;
  const registry = new UiRegistry(() => available);
  const signal = new AbortController().signal;
  const mode = {
    title: "Review",
    icon: "blocks",
    alias: "review",
    action: "toggle",
  };
  registry.register(
    "example.review",
    {
      id: "example.review.mode",
      slot: "yomni.conversation.before-composer",
      scope: "project",
      requiredPermissions: [],
      composerMode: mode,
      actions: ["toggle"],
      act: async () => {
        enabled = !enabled;
      },
      render: async () => ({
        title: "Review",
        data: { enabled },
        children: [],
      }),
    },
    signal,
  );
  expect(registry.list("project")[0]).toMatchObject({
    composerMode: mode,
    scope: "project",
  });
  const context = { projectId: "project", sessionId: "", runId: "ui", signal };
  const request = {
    id: "example.review.mode",
    projectId: "project",
    sessionId: "",
    locale: "en",
  };
  expect(
    await registry.request({ ...request, action: { id: "toggle" } }, context),
  ).toMatchObject({ data: { enabled: true } });
  available = false;
  expect(registry.list("project")).toEqual([]);
  await expect(registry.request(request, context)).rejects.toThrow(
    "unavailable",
  );
});

it("rejects modes without an admitted toggle action or outside the composer slot", () => {
  for (const override of [
    { actions: [] },
    { slot: "yomni.ui.panel" as const },
    {
      composerMode: {
        title: "Review",
        alias: "invalid alias",
        action: "toggle",
      },
    },
  ]) {
    expect(() =>
      new UiRegistry(() => true).register(
        "example.review",
        {
          id: "example.review.mode",
          slot: "yomni.conversation.before-composer",
          requiredPermissions: [],
          composerMode: { title: "Review", alias: "review", action: "toggle" },
          actions: ["toggle"],
          act: async () => {},
          render: async () => ({ title: "Review", children: [] }),
          ...override,
        },
        new AbortController().signal,
      ),
    ).toThrow();
  }
});

it("localizes two unrelated plugin modes with regional and English fallback while retaining their actions", async () => {
  const registry = new UiRegistry(() => true);
  const signal = new AbortController().signal;
  const actions = vi.fn();
  for (const [owner, title, alias] of [
    ["example.review", "Review", "review"],
    ["other.research", "Research", "research"],
  ] as const)
    registry.register(
      owner,
      {
        id: `${owner}.mode`,
        slot: "yomni.conversation.before-composer",
        scope: "project",
        requiredPermissions: [],
        composerMode: {
          title: title!,
          description: "Source description",
          alias: alias!,
          action: "toggle",
          locales: {
            en: { description: "English details" },
            zh: { title: `${title} 中文`, description: "中文说明" },
            "zh-CN": { title: `${title} 简体` },
          },
        },
        actions: ["toggle"],
        act: async (_action, _context, request) => {
          actions(request.action);
        },
        render: async () => ({ title: title!, children: [] }),
      },
      signal,
    );
  ui.descriptors = registry.list("project");
  let modes: ReturnType<typeof usePluginComposerModes>["modes"] = [];
  const readModes = () => {
    function Probe() {
      modes = usePluginComposerModes().modes;
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return modes.map(({ title, description, alias, action }) => ({
      title,
      description,
      alias,
      action,
    }));
  };
  ui.locale = "zh-CN";
  expect(readModes()).toEqual([
    {
      title: "Review 简体",
      description: "中文说明",
      alias: "review",
      action: "toggle",
    },
    {
      title: "Research 简体",
      description: "中文说明",
      alias: "research",
      action: "toggle",
    },
  ]);
  ui.locale = "zh-TW";
  expect(readModes().map((mode) => mode.title)).toEqual([
    "Review 中文",
    "Research 中文",
  ]);
  ui.locale = "fr-FR";
  expect(readModes()).toEqual([
    {
      title: "Review",
      description: "English details",
      alias: "review",
      action: "toggle",
    },
    {
      title: "Research",
      description: "English details",
      alias: "research",
      action: "toggle",
    },
  ]);
  for (const mode of modes)
    await registry.request(
      {
        id: mode.id,
        projectId: "project",
        sessionId: "",
        locale: "zh-CN",
        action: { id: mode.action },
      },
      { projectId: "project", sessionId: "", runId: "ui", signal },
    );
  expect(actions.mock.calls.map(([action]) => action.id)).toEqual([
    "toggle",
    "toggle",
  ]);
  ui.descriptors[0]!.composerMode!.locales!.zh!.title =
    "Changed outside registry";
  expect(registry.list("project")[0]!.composerMode!.locales!.zh!.title).toBe(
    "Review 中文",
  );
});

it("rejects localized routing fields rather than translating slash aliases or action IDs", () => {
  expect(() =>
    new UiRegistry(() => true).register(
      "example.mode",
      {
        id: "example.mode.toggle",
        slot: "yomni.conversation.before-composer",
        requiredPermissions: [],
        composerMode: {
          title: "Review",
          alias: "review",
          action: "toggle",
          locales: {
            zh: { title: "审阅", alias: "translated", action: "other" },
          },
        },
        actions: ["toggle"],
        act: async () => {},
        render: async () => ({ title: "Review", children: [] }),
      } as unknown as PluginUiContribution,
      new AbortController().signal,
    ),
  ).toThrow();
});

it("shares only an input's current read and drops errors and stale completions", async () => {
  const controls = composerInputs([]);
  const other = composerInputs([]);
  const view = { title: "Review", children: [], data: { enabled: true } };
  const first = Promise.withResolvers<typeof view>();
  const retry = Promise.withResolvers<typeof view>();
  controls.onRead("review", first.promise);
  expect(controls.reading("review")).toBe(first.promise);
  expect(other.reading("review")).toBeUndefined();
  controls.onRead("review", retry.promise);
  first.resolve(view);
  await first.promise;
  expect(controls.reading("review")).toBe(retry.promise);
  retry.reject(new Error("disabled"));
  await expect(retry.promise).rejects.toThrow("disabled");
  expect(controls.reading("review")).toBeUndefined();
});
