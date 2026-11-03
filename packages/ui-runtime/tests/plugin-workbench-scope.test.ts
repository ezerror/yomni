import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiDescriptor } from "@anypal/contracts";
import type { ReactElement } from "react";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as any[],
  effects: [] as (() => void)[],
  cleanups: [] as (() => void)[],
  revisions: {},
  resolveProjectId: (scope?: string | null): string | undefined =>
    scope && !["independent", "recent"].includes(scope) ? scope : undefined,
  uiRequest: vi.fn(),
  preparation: [] as { pending: boolean; error?: unknown }[],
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
  useEffect(effect: () => (() => void) | void, deps: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.values[index];
    if (
      previous &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    const entry = { deps, cleanup: undefined as (() => void) | undefined };
    hooks.values[index] = entry;
    hooks.effects.push(() => {
      previous?.cleanup?.();
      entry.cleanup = effect() || undefined;
      if (entry.cleanup) hooks.cleanups.push(entry.cleanup);
    });
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("../src/page-transition", () => ({
  usePagePreparation: (pending: boolean, error?: unknown) =>
    hooks.preparation.push({ pending, error }),
}));
vi.mock("@anypal/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({ ui: { uiRequest: hooks.uiRequest } }),
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({
  usePluginUi: () => ({
    revisions: hooks.revisions,
    resolveProjectId: hooks.resolveProjectId,
  }),
}));
vi.mock("../src/features/plugin-ui/HostPanelRenderer", () => ({
  HostPanelRenderer: () => null,
}));
vi.mock("../src/features/plugin-ui/PluginView", () => ({
  PluginView: () => null,
}));
import { PluginWorkbench } from "../src/features/plugin-ui/PluginWorkbench";
import { PluginView } from "../src/features/plugin-ui/PluginView";
import { HostPanelRenderer } from "../src/features/plugin-ui/HostPanelRenderer";
import { Button } from "@anypal/ui/primitives";

const descriptor = {
  id: "fixture.workbench",
  owner: "fixture",
  slot: "pal.ui.workbench",
  workbench: { title: "Fixture" },
} satisfies PluginUiDescriptor;
const ownerResolver = hooks.resolveProjectId;
function render(projectId: string, hostRenderer?: string) {
  hooks.cursor = 0;
  hooks.effects = [];
  const result = PluginWorkbench({
    descriptor: { ...descriptor, ...(hostRenderer ? { hostRenderer } : {}) },
    projectId,
  });
  for (const effect of hooks.effects) effect();
  return result;
}
function content(element: ReactElement) {
  return (element.props as { children: ReactElement[] }).children.find(
    (child) => child?.type === PluginView,
  )!;
}
type Node = ReactElement<Record<string, any>>;
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Node;
  return [node, ...nodes(node.props.children)];
}
function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "props" in value)
    return text((value as Node).props.children);
  return "";
}
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
beforeEach(() => {
  hooks.values = [];
  hooks.cleanups = [];
  hooks.preparation = [];
  hooks.revisions = {};
  hooks.resolveProjectId = ownerResolver;
  hooks.uiRequest
    .mockReset()
    .mockResolvedValue({ children: [{ type: "text", text: "Ready" }] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup();
  vi.restoreAllMocks();
});

it.each(["independent", "recent", "project-a"])(
  "uses the owner's %s scope consistently for declarative reads and actions",
  async (scope) => {
    render(scope);
    await flush();
    const rendered = content(render(scope));
    expect(rendered).toBeDefined();
    const act = (
      rendered.props as { act(id: string, value: string): Promise<boolean> }
    ).act;
    expect(await act("save", "value")).toBe(true);
    expect(hooks.uiRequest).toHaveBeenCalledTimes(2);
    const [read, action] = hooks.uiRequest.mock.calls.map(
      ([request]) => request,
    );
    expect(read).toMatchObject({
      id: descriptor.id,
      sessionId: "",
      locale: "en",
    });
    expect(action).toMatchObject({
      ...read,
      action: { id: "save", value: "value" },
    });
    for (const request of [read, action]) {
      if (scope === "project-a") expect(request.projectId).toBe(scope);
      else expect(request).not.toHaveProperty("projectId");
    }
  },
);

it("refreshes when the owner changes its scope resolver", async () => {
  render("local-scope");
  await flush();
  hooks.resolveProjectId = () => "resolved-project";
  render("local-scope");
  expect(hooks.uiRequest).toHaveBeenLastCalledWith(
    expect.objectContaining({ projectId: "resolved-project" }),
  );
});

it("keeps real failures actionable for reads and actions without displaying raw host errors", async () => {
  const error = new Error("Project NOT_FOUND");
  hooks.uiRequest.mockRejectedValueOnce(error);
  render("deleted-project");
  await flush();
  let element = render("deleted-project");
  expect(text(element)).toContain(
    "Could not update plugin content. Please retry.",
  );
  expect(text(element)).not.toContain("Project NOT_FOUND");
  expect(hooks.preparation.at(-1)).toEqual({ pending: true, error });
  expect(console.warn).toHaveBeenCalledWith(
    "Plugin workbench could not be read",
    error,
  );

  nodes(element)
    .find((node) => node.type === Button)!
    .props.onClick();
  render("deleted-project");
  await flush();
  element = render("deleted-project");
  hooks.uiRequest.mockRejectedValueOnce(error);
  expect(
    await (content(element).props as { act(id: string): Promise<boolean> }).act(
      "save",
    ),
  ).toBe(false);
  element = render("deleted-project");
  expect(text(element)).toContain(
    "Could not update plugin content. Please retry.",
  );
  expect(text(element)).not.toContain("Project NOT_FOUND");
  expect(content(element)).toBeDefined();
  expect(console.warn).toHaveBeenCalledWith(
    "Plugin workbench action failed",
    error,
  );
  expect(
    hooks.uiRequest.mock.calls.every(
      ([request]) => request.projectId === "deleted-project",
    ),
  ).toBe(true);
});

it("retains a successful same-request view throughout an unresolved refresh and then replaces it", async () => {
  render("project-a");
  await flush();
  const first = content(render("project-a"));
  const pending = deferred<{ children: { type: string; text: string }[] }>();
  hooks.uiRequest.mockReturnValueOnce(pending.promise);
  hooks.revisions = { fixture: 1 };
  const refreshing = render("project-a");
  expect(content(refreshing).props.nodes).toEqual(first.props.nodes);
  expect(hooks.preparation.at(-1)).toEqual({
    pending: false,
    error: undefined,
  });
  pending.resolve({ children: [{ type: "text", text: "Updated" }] });
  await flush();
  expect(content(render("project-a")).props.nodes).toEqual([
    { type: "text", text: "Updated" },
  ]);
});

it("hides the old view as soon as the normalized request scope changes", async () => {
  render("project-a");
  await flush();
  render("project-a");
  const pending = deferred<{ children: { type: string; text: string }[] }>();
  hooks.uiRequest.mockReturnValueOnce(pending.promise);
  expect(content(render("project-b"))).toBeUndefined();
  expect(hooks.preparation.at(-1)).toEqual({ pending: true, error: undefined });
  pending.resolve({ children: [{ type: "text", text: "Project B" }] });
  await flush();
  expect(content(render("project-b")).props.nodes).toEqual([
    { type: "text", text: "Project B" },
  ]);
});

it("discards an old request's late settlement after its effect is cancelled by a scope change", async () => {
  const a = deferred<{ children: { type: string; text: string }[] }>();
  const b = deferred<{ children: { type: string; text: string }[] }>();
  hooks.uiRequest.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  render("project-a");
  render("project-b");
  b.resolve({ children: [{ type: "text", text: "Project B" }] });
  await flush();
  expect(content(render("project-b")).props.nodes[0].text).toBe("Project B");
  a.resolve({ children: [{ type: "text", text: "Stale A" }] });
  await flush();
  expect(content(render("project-b")).props.nodes[0].text).toBe("Project B");
  expect(hooks.preparation.at(-1)).toEqual({
    pending: false,
    error: undefined,
  });
});

it("keeps a successful view and readiness when its background refresh fails", async () => {
  render("project-a");
  await flush();
  render("project-a");
  hooks.uiRequest.mockRejectedValueOnce(new Error("refresh failed"));
  hooks.revisions = { fixture: 1 };
  render("project-a");
  await flush();
  const element = render("project-a");
  expect(content(element).props.nodes[0].text).toBe("Ready");
  expect(text(element)).toContain(
    "Could not update plugin content. Please retry.",
  );
  expect(hooks.preparation.at(-1)).toEqual({
    pending: false,
    error: undefined,
  });
});

it("leaves host-rendered requests to the central HostPanelRenderer boundary", () => {
  const element = render("independent", "fixture");
  const panel = element.props.children as ReactElement<{
    request: { projectId: string };
  }>;
  expect(panel.type).toBe(HostPanelRenderer);
  expect(panel.props.request.projectId).toBe("independent");
  expect(hooks.uiRequest).not.toHaveBeenCalled();
});
