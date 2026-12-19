import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/page-transition", () => ({ usePagePreparation: vi.fn() }));
import type { PluginUiDescriptor } from "@yomni/contracts";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  listeners: new Set<(event: { sessionId?: string }) => void>(),
  platform: {},
  context: {
    projectId: "a",
    sessionId: "s",
    resolveProjectId: (value?: string | null) => value || undefined,
  },
  read: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: () => hooks.context,
  use: () => hooks.context,
  useState(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => (hooks.values[index] = value),
    ];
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
vi.mock("@yomni/plugin-sdk/application-clients", async original => ({
  ...await original<typeof import("@yomni/plugin-sdk/application-clients")>(),
  useApplicationServices: vi.fn(),
  scopedPlugins: (projectId: string, sessionId: string, platform: unknown) => ({
    uiSlotDirectory: (position: string) =>
      hooks.read(projectId, sessionId, position, platform),
  }),
  observePluginChanges: (listener: (event: { sessionId?: string }) => void) => {
    hooks.listeners.add(listener);
    return () => hooks.listeners.delete(listener);
  },
}));
import { useUiSlotDirectory } from "../src/features/plugin-ui/PluginUiProvider";

function dispose() {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
}
function render(projectId = "a", sessionId = "s", active = true) {
  hooks.cursor = 0;
  hooks.pending = [];
  const result = useUiSlotDirectory("yomni.app-conversations.panels", {
    projectId,
    sessionId,
    active,
  });
  for (const effect of hooks.pending) effect();
  return result;
}
const descriptors = (id: string) => [{ id }] as PluginUiDescriptor[];
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
beforeEach(() => {
  hooks.values = [];
  hooks.read.mockReset();
});
afterEach(dispose);

it("keeps resolved descriptors only for their current live scope without refetching on a render", async () => {
  const value = descriptors("a-panel");
  hooks.read.mockResolvedValue(value);
  expect(render()).toEqual([]);
  await flush();
  expect(render()).toBe(value);
  expect(render()).toBe(value);
  expect(hooks.read.mock.calls).toEqual([
    ["a", "s", "yomni.app-conversations.panels", hooks.platform],
  ]);
  expect(render("b", "other")).toEqual([]);
  await flush();
  expect(render("b", "other")).toBe(value);
  expect(render("b", "other", false)).toEqual([]);
  expect(hooks.listeners.size).toBe(0);
});

it("discards late scope and refresh responses while accepting the newest declared directory", async () => {
  const complete: ((value: PluginUiDescriptor[]) => void)[] = [];
  hooks.read.mockImplementation(
    () => new Promise((resolve) => complete.push(resolve)),
  );
  render();
  render("b", "new-session");
  complete[0]!(descriptors("old-scope"));
  await flush();
  expect(render("b", "new-session")).toEqual([]);
  for (const listener of hooks.listeners) listener({ sessionId: "unrelated" });
  expect(hooks.read).toHaveBeenCalledTimes(2);
  for (const listener of hooks.listeners)
    listener({ sessionId: "new-session" });
  const current = descriptors("current");
  complete[2]!(current);
  complete[1]!(descriptors("old-refresh"));
  await flush();
  expect(render("b", "new-session")).toBe(current);
});

it("retries a failed directory on the next change and releases an account's pending results on unmount", async () => {
  hooks.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
  render();
  await flush();
  for (const listener of hooks.listeners) listener({});
  await flush();
  expect(render()).toEqual([]);
  expect(hooks.read).toHaveBeenCalledTimes(2);
  let complete!: (value: PluginUiDescriptor[]) => void;
  hooks.read.mockImplementationOnce(
    () => new Promise((resolve) => (complete = resolve)),
  );
  for (const listener of hooks.listeners) listener({});
  dispose();
  hooks.values = [];
  const next = descriptors("next-account");
  hooks.read.mockResolvedValue(next);
  render();
  complete(descriptors("previous-account"));
  await flush();
  expect(render()).toBe(next);
  expect(hooks.listeners.size).toBe(1);
});
