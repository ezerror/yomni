import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiDescriptor } from "@yomni/contracts";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  descriptors: [] as PluginUiDescriptor[],
  context: {
    revisions: {} as Record<string, number>,
    resolveProjectId: (value?: string | null) => value || undefined,
  },
  read: vi.fn(),
  platform: {
    ui: {
      uiRequest: (_request: unknown): Promise<unknown> =>
        Promise.resolve(undefined),
    },
  },
  language: "en",
}));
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
  useRef(initial: unknown) {
    const index = hooks.cursor++;
    return (hooks.values[index] ??= { current: initial });
  },
  useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    if (
      previous &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    hooks.pending.push(() => {
      previous?.stop?.();
      hooks.effects.set(index, { deps, stop: effect() });
    });
  },
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => hooks.platform,
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({
  usePluginUi: () => hooks.context,
  useMountedUiSlot: () => hooks.descriptors,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: hooks.language } }),
}));
vi.mock("@yomni/ui/primitives", () => ({ Button: "button" }));
vi.mock("@yomni/ui/menu", () => ({ MenuSurface: "menu" }));
vi.mock("@yomni/ui/popover-morph", () => ({ PopoverMorph: "popover" }));
vi.mock("@yomni/ui/tooltip", () => ({ Tooltip: "tooltip" }));
vi.mock("@yomni/ui/icons", () => ({ Settings: "settings" }));
vi.mock("../src/features/plugin-ui/PluginView", () => ({
  PluginView: "plugin-view",
}));
import { ComposerEnvironment } from "../src/features/plugin-ui/ComposerEnvironment";

function render(projectId = "project") {
  hooks.cursor = 0;
  hooks.pending = [];
  const result = ComposerEnvironment({ projectId, disabled: false });
  for (const effect of hooks.pending) effect();
  return result;
}
const flush = async () => {
  for (let index = 0; index < 6; index++) await Promise.resolve();
};
const descriptor = (id: string, owner = id) =>
  ({
    id,
    owner,
    slot: "yomni.composer.environment",
    requiredPermissions: [],
    actions: [],
  }) as PluginUiDescriptor;
function nodes(
  tree: unknown,
): { type: unknown; props: Record<string, unknown> }[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object" || !("props" in tree)) return [];
  const node = tree as { type: unknown; props: Record<string, unknown> };
  return [node, ...nodes(node.props.children)];
}
beforeEach(() => {
  hooks.values = [];
  hooks.descriptors = [descriptor("first", "owner.one")];
  hooks.context.revisions = {};
  hooks.read.mockReset().mockResolvedValue({
    title: "Local",
    children: [{ type: "text", text: "Healthy" }],
  });
  hooks.platform.ui.uiRequest = hooks.read;
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
  vi.unstubAllGlobals();
});

it("does not re-read environment views for unrelated notifications or equivalent new directories", async () => {
  render();
  await flush();
  render();
  expect(hooks.read).toHaveBeenCalledTimes(1);
  for (const owner of ["yomni.memory", "yomni.channels"]) {
    hooks.context.revisions = { ...hooks.context.revisions, [owner]: 1 };
    hooks.descriptors = hooks.descriptors.map((item) => ({
      ...item,
      actions: [...item.actions],
    }));
    render();
    await flush();
  }
  expect(hooks.read).toHaveBeenCalledTimes(1);
  hooks.context.revisions = { ...hooks.context.revisions, "owner.one": 1 };
  render();
  await flush();
  expect(hooks.read).toHaveBeenCalledTimes(2);
  hooks.descriptors = [descriptor("first", "replacement")];
  render();
  await flush();
  expect(hooks.read).toHaveBeenCalledTimes(3);
  hooks.descriptors = [];
  render();
  await flush();
  expect(
    nodes(render()).some(
      (node) => node.props["aria-label"] === "Execution environment",
    ),
  ).toBe(true);
  render("");
  await flush();
  expect(render("")).toBeNull();
});

it("keeps a healthy environment rendered beside a failing provider and recovers its controls", async () => {
  hooks.descriptors.push(descriptor("broken"));
  hooks.read.mockImplementation(async (request: { id: string }) => {
    if (request.id === "broken") throw new Error("Provider unavailable");
    return { title: "Local", children: [{ type: "text", text: "Healthy" }] };
  });
  render();
  await flush();
  let tree = nodes(render());
  expect(tree.filter((node) => node.type === "plugin-view")).toHaveLength(1);
  expect(tree.some((node) => node.props.role === "alert")).toBe(true);
  hooks.read.mockResolvedValue({ title: "Recovered", children: [] });
  hooks.context.revisions = { broken: 1 };
  render();
  await flush();
  tree = nodes(render());
  expect(tree.filter((node) => node.type === "plugin-view")).toHaveLength(2);
  expect(tree.some((node) => node.props.role === "alert")).toBe(false);
});

it("drops the previous project's controls while the next project loads", async () => {
  render("local");
  await flush();
  expect(nodes(render("local")).some((node) => node.type === "plugin-view")).toBe(true);
  const next = { title: "Remote", children: [{ type: "text", text: "Remote controls" }] };
  hooks.read.mockResolvedValueOnce(next);
  expect(nodes(render("remote")).some((node) => node.type === "plugin-view")).toBe(false);
  await flush();
  expect(
    nodes(render("remote")).find((node) => node.type === "plugin-view")?.props.nodes,
  ).toEqual(next.children);
});
