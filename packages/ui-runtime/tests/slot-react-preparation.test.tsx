import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { PluginSlotItem, PluginSlotSnapshot, PluginSurfaceSnapshot } from "@yomni/contracts";

interface Effect {
  deps?: readonly unknown[];
  setup: () => (() => void) | void;
  cleanup?: (() => void) | undefined;
  layout: boolean;
}
interface HookStore {
  values: any[];
  effects: Map<number, Effect>;
}
const runtime = vi.hoisted(() => ({
  cursor: 0,
  store: undefined as HookStore | undefined,
  pending: [] as (() => void)[],
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const state = (initial: unknown) => {
    const store = runtime.store!;
    const index = runtime.cursor++;
    if (!(index in store.values))
      store.values[index] = typeof initial === "function" ? initial() : initial;
    return [
      store.values[index],
      (next: any) => {
        store.values[index] =
          typeof next === "function" ? next(store.values[index]) : next;
      },
    ];
  };
  const effect = (
    setup: Effect["setup"],
    deps: Effect["deps"],
    layout: boolean,
  ) => {
    const store = runtime.store!;
    const index = runtime.cursor++;
    const previous = store.effects.get(index);
    if (
      deps &&
      previous?.deps &&
      deps.every((value, i) => Object.is(value, previous.deps![i]))
    )
      return;
    runtime.pending.push(() => {
      previous?.cleanup?.();
      store.effects.set(index, {
        setup,
        deps,
        layout,
        cleanup: setup() || undefined,
      });
    });
  };
  return {
    ...react,
    useState: state,
    useCallback: (callback: unknown) => callback,
    useReducer: (reduce: (previous: any) => any, initial: unknown) => {
      const [value, update] = state(initial);
      return [value, () => update(reduce)];
    },
    useRef(initial: unknown) {
      return (runtime.store!.values[runtime.cursor++] ??= { current: initial });
    },
    useMemo(factory: () => unknown, deps: unknown[]) {
      const store = runtime.store!,
        index = runtime.cursor++;
      const previous = store.values[index];
      if (
        !previous ||
        deps.some((value, i) => !Object.is(value, previous.deps[i]))
      )
        store.values[index] = { deps, value: factory() };
      return store.values[index].value;
    },
    useEffect: (setup: Effect["setup"], deps?: Effect["deps"]) =>
      effect(setup, deps, false),
    useLayoutEffect: (setup: Effect["setup"], deps?: Effect["deps"]) =>
      effect(setup, deps, true),
  };
});
import { useHostSurfaceSnapshot, useSlots } from "@yomni/plugin-sdk/slot-react";

const stores: HookStore[] = [];
function store() {
  const value = { values: [], effects: new Map() };
  stores.push(value);
  return value;
}
function render<T>(target: HookStore, body: () => T): T {
  runtime.store = target;
  runtime.cursor = 0;
  runtime.pending = [];
  const result = body();
  for (const effect of runtime.pending) effect();
  return result;
}
function dispose(target: HookStore) {
  for (const effect of target.effects.values()) effect.cleanup?.();
  target.effects.clear();
}
function component(element: ReactElement<any>, target: HookStore) {
  return render(target, () =>
    (element.type as (props: any) => ReactElement<any>)(element.props),
  );
}
function children(group: ReactElement<any>): ReactElement<any>[] {
  return group.props.children;
}
const item = (handle: string): PluginSlotItem => ({
  id: "view",
  owner: "fixture",
  handle,
  content: { props: { handle } },
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
function fixture() {
  const hook = store(),
    group = store();
  const disposal = new Set<() => void>();
  const initial: PluginSlotSnapshot = {
    revision: 1,
    mode: "ui",
    context: { scope: "a" },
    contributions: [item("first")],
    diagnostics: [],
  };
  let snapshot = initial;
  let next: (value: PluginSlotSnapshot) => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const load = vi.fn();
  const mount = {
    id: "mount",
    snapshot: vi.fn(async () => snapshot),
    update: vi.fn(async ({ context }) => (snapshot = { ...snapshot, context })),
    subscribe: vi.fn((listener, error) => {
      next = listener;
      fail = error;
      listener(snapshot);
      return vi.fn();
    }),
    onDispose: (listener: () => void) => {
      disposal.add(listener);
      return () => disposal.delete(listener);
    },
    loadComponent: load,
    services: () => ({}),
    slots: () => ({}),
    invoke: vi.fn(),
    dispose: vi.fn(async () => {
      for (const listener of disposal) listener();
      disposal.clear();
    }),
  };
  const api = {
    slots: { mount: vi.fn(async () => mount) },
  } as unknown as Parameters<typeof useSlots>[0]["api"];
  const read = (scope = "a", active = true, preload = false) =>
    render(hook, () =>
      useSlots({ api, slot: "fixture.body", context: { scope }, active, preload }),
    );
  const preparation = vi.fn();
  const draw = (state: ReturnType<typeof useSlots>) =>
    component(
      state.render(undefined, undefined, {
        onPreparation: preparation,
      }) as ReactElement<any>,
      group,
    );
  return {
    read,
    draw,
    preparation,
    mount,
    load,
    group,
    hook,
    api,
    fail: (error: unknown) => fail(error),
    emit: (value: PluginSlotSnapshot) => {
      snapshot = value;
      next(value);
    },
    initial,
  };
}
beforeEach(() => {
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
});
afterEach(() => {
  for (const value of stores.splice(0)) dispose(value);
  vi.unstubAllGlobals();
});

it("uses a workbench seed once, respects later actions and refreshes on resume", async () => {
  const hook = store();
  const view = (title: string): PluginSurfaceSnapshot => ({
    slot: "workbench", locale: "en", view: { title, children: [], data: { title } },
  });
  const queued = deferred<PluginSurfaceSnapshot>();
  const load = vi.fn().mockReturnValueOnce(queued.promise).mockResolvedValue(view("resumed"));
  const changes = new Set<() => void>();
  const api = {
    ready: async () => {},
    snapshot: load,
    onChanged(listener: () => void) {
      changes.add(listener);
      return () => { changes.delete(listener); };
    },
    onThemeChanged: () => () => {},
  };
  const open = (active = true) => render(hook, () => useHostSurfaceSnapshot(api, view("initial"), active));
  const first = open();
  await flush();
  expect(load).not.toHaveBeenCalled();
  for (const changed of changes) changed();
  first.accept(view("saved"));
  queued.resolve(view("stale"));
  await flush();
  expect(open().snapshot.view.title).toBe("saved");
  open(false);
  expect(changes.size).toBe(0);
  open();
  await flush();
  expect(load).toHaveBeenCalledTimes(2);
  expect(open().snapshot.view.title).toBe("resumed");
});

it("waits past the snapshot, shares one load per mount/handle, and commits an already prepared component", async () => {
  const f = fixture(),
    loaded = deferred<() => null>();
  f.load.mockReturnValue(loaded.promise);
  expect(f.read().ready).toBe(false);
  await flush();
  const state = f.read();
  expect(state.ready).toBe(true);
  expect(f.mount.snapshot).not.toHaveBeenCalled();
  expect(children(f.draw(state))).toEqual([]);
  expect(f.preparation).toHaveBeenLastCalledWith(true, undefined);
  f.draw(f.read());
  await flush();
  expect(f.load).toHaveBeenCalledTimes(1);
  const View = () => null;
  loaded.resolve(View);
  await flush();
  const rendered = children(f.draw(f.read()));
  expect(rendered[0]!.props.component).toBe(View);
  expect(f.preparation).toHaveBeenLastCalledWith(false, undefined);
  const boundary = component(rendered[0]!, store());
  expect(boundary.props.children.type).toBe(View);
  expect(f.load).toHaveBeenCalledTimes(1);
});

it("prepares a requested component before rendering without mounting it or loading it twice", async () => {
  const f = fixture(), view = vi.fn(() => null);
  f.load.mockResolvedValue(view);
  f.read("a", true, true);
  await flush();
  f.read("a", true, true);
  await flush();
  expect(f.load).toHaveBeenCalledOnce();
  expect(view).not.toHaveBeenCalled();
  expect(children(f.draw(f.read("a", true, true)))[0]!.props.component).toBe(view);
  await flush();
  expect(f.load).toHaveBeenCalledOnce();
});

it("awaits the selected modules and reuses their already prepared resources on commit", async () => {
  const f = fixture(), loaded = deferred<() => null>();
  f.load.mockReturnValue(loaded.promise);
  f.read();
  await flush();
  const state = f.read();
  const first = state.prepare(state.contributions);
  const second = state.prepare(state.contributions);
  await flush();
  expect(f.load).toHaveBeenCalledOnce();
  const view = vi.fn(() => null);
  loaded.resolve(view);
  await Promise.all([first, second]);
  expect(view).not.toHaveBeenCalled();
  expect(children(f.draw(f.read()))[0]!.props.component).toBe(view);
  expect(f.load).toHaveBeenCalledOnce();
});

it("updates the context if it changes while the mount is opening", async () => {
  const f = fixture();
  f.read("a");
  expect(f.read("b").ready).toBe(false);
  await flush();
  expect(f.read("b").ready).toBe(false);
  await flush();
  expect(f.read("b").context).toEqual({ scope: "b" });
  expect(f.read("b").ready).toBe(true);
  expect(f.mount.update).toHaveBeenCalledTimes(1);
});

it("keeps successful same-scope content during a replacement and a refresh failure", async () => {
  const f = fixture();
  f.load.mockResolvedValue(() => null);
  f.read();
  await flush();
  f.draw(f.read());
  await flush();
  f.draw(f.read());
  const pending = deferred<() => null>();
  f.load.mockReturnValueOnce(pending.promise);
  f.emit({ ...f.initial, revision: 2, contributions: [item("second")] });
  expect(children(f.draw(f.read()))[0]!.props.item.handle).toBe("first");
  expect(f.preparation).toHaveBeenLastCalledWith(true, undefined);
  f.fail(new Error("refresh failed"));
  const failed = f.read();
  expect(failed.error).toContain("refresh failed");
  expect(failed.contributions[0]!.handle).toBe("second");
  pending.resolve(() => null);
  await flush();
  expect(children(f.draw(f.read()))[0]!.props.item.handle).toBe("second");
});

it("does not carry a previous scope's snapshot or module-bound interfaces into a new scope", async () => {
  const f = fixture();
  f.load.mockResolvedValue(() => null);
  f.read();
  await flush();
  f.draw(f.read());
  await flush();
  f.draw(f.read());
  const pending = deferred<PluginSlotSnapshot>();
  f.mount.update.mockReturnValueOnce(pending.promise);
  const next = f.read("b");
  expect(next.ready).toBe(false);
  expect(next.contributions).toEqual([]);
  expect(next.render()).toBeFalsy();
  pending.resolve({ ...f.initial, context: { scope: "b" } });
  await flush();
  dispose(f.group);
  f.group.values = [];
  f.draw(f.read("b"));
  await flush();
  expect(f.load).toHaveBeenCalledTimes(2);
});

it("reports module and component failures instead of announcing a ready candidate", async () => {
  const f = fixture(),
    error = new Error("module unavailable");
  f.load.mockRejectedValue(error);
  f.read();
  await flush();
  f.draw(f.read());
  await flush();
  const unavailable = f.draw(f.read());
  expect(unavailable.props.role).toBe("alert");
  expect(f.preparation).toHaveBeenLastCalledWith(false, error);

  f.load.mockResolvedValue(() => null);
  f.emit({ ...f.initial, revision: 2, contributions: [item("other")] });
  f.draw(f.read());
  await flush();
  const child = children(f.draw(f.read()))[0]!;
  const renderError = new Error("render failed");
  child.props.onError(renderError);
  f.draw(f.read());
  expect(f.preparation).toHaveBeenLastCalledWith(false, renderError);
});

it("retains a live signal across StrictMode effect replay and releases it with the component", async () => {
  const f = fixture();
  f.load.mockResolvedValue(() => null);
  f.read();
  await flush();
  f.draw(f.read());
  await flush();
  const child = children(f.draw(f.read()))[0]!,
    childStore = store();
  const boundary = component(child, childStore);
  const signal: AbortSignal = boundary.props.children.props.api.signal;
  for (const effect of childStore.effects.values()) {
    effect.cleanup?.();
    effect.cleanup = effect.setup() || undefined;
  }
  await flush();
  expect(signal.aborted).toBe(false);
  dispose(childStore);
  await flush();
  expect(signal.aborted).toBe(true);
});

it("does not preload unselected entries and releases the slot when active becomes false", async () => {
  const f = fixture();
  f.load.mockResolvedValue(() => null);
  f.read();
  await flush();
  f.emit({ ...f.initial, contributions: [item("first"), item("unselected")] });
  const state = f.read();
  component(
    state.render([state.contributions[0]!]) as ReactElement<any>,
    f.group,
  );
  await flush();
  expect(f.load.mock.calls.map(([value]) => value.handle)).toEqual(["first"]);
  expect(f.read("a", false).ready).toBe(false);
  expect(f.mount.dispose).toHaveBeenCalledTimes(1);
});

it("keeps mount failures observable even when no mount was acquired", async () => {
  const f = fixture();
  vi.mocked(f.api.slots.mount).mockRejectedValueOnce(new Error("mount failed"));
  f.read();
  await flush();
  expect(f.read().error).toContain("mount failed");
});
