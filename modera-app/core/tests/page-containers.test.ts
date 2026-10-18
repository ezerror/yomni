import { expect, it, vi } from "vitest";
import {
  PageContainers,
  type HostPageBinding,
} from "../apps/desktop/src/main/web-preview/page-containers";
import type { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";

function setup() {
  const closers = new Map<string, () => void>();
  const surfaces = {
    attach: vi.fn(),
    pageScope: vi.fn(async () => []),
    registerNativePanel: (id: string, _parent: unknown, close: () => void) =>
      closers.set(id, close),
    unregisterNativePanel: (id: string) => closers.delete(id),
  } as unknown as SurfaceService;
  const parent = {
    id: 1,
    once: vi.fn(),
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 1000, height: 800 }),
    webContents: { send: vi.fn(), getZoomFactor: () => 1 },
  } as unknown as Electron.BrowserWindow;
  const binding: HostPageBinding = {
    parent,
    owner: "example.browser",
    projectId: "project",
    request: {
      id: "example.panel",
      sessionId: "session",
      projectId: "project",
      locale: "en",
      resource: "one",
    },
    assert: vi.fn(),
    release: vi.fn(),
  };
  return { registry: new PageContainers(surfaces), binding, closers };
}

it("a remounted host panel retains the container until its final binding closes", () => {
  const { registry, binding } = setup();
  const close = vi.fn();
  registry.onClose = close;
  registry.bind("first", binding);
  const original = registry.get("first");
  registry.bind("second", {
    ...binding,
    request: { ...binding.request, locale: "zh-CN" },
  });
  expect(registry.get("second")).toBe(original);
  registry.release("first");
  expect(registry.get("second")).toBe(original);
  expect(close).not.toHaveBeenCalled();
  registry.release("second");
  expect(close).toHaveBeenCalledWith(original);
});

it("a transferred container survives a discarded mount and is claimed by its real panel", async () => {
  const { registry, binding, closers } = setup();
  registry.bind("source", binding);
  const target = (await registry.get("source").prepare(["two"]))[0]!;
  registry.bind("discarded", { ...binding, request: target.request });
  expect(registry.get("discarded")).toBe(target);
  registry.release("discarded");
  expect(closers.has(target.id)).toBe(true);
  registry.bind("real", { ...binding, request: target.request });
  expect(registry.get("real")).toBe(target);
  registry.layout("real", {
    x: 0,
    y: 100,
    width: 1000,
    height: 700,
    visible: true,
  });
  registry.release("real");
  expect(closers.has(target.id)).toBe(false);
});

it("host tab closure releases all bindings and revocation rejects further page access", () => {
  const { registry, binding, closers } = setup();
  let revoked = false;
  const assert = () => {
    if (revoked) throw new Error("revoked");
  };
  registry.bind("first", { ...binding, assert });
  const owner = registry.get("first");
  registry.bind("second", { ...binding, assert });
  revoked = true;
  expect(() => registry.get("second")).toThrow("revoked");
  closers.get(owner.id)!();
  expect(binding.release).toHaveBeenCalledTimes(2);
  expect(() => registry.get("first")).toThrow("unavailable");
});

it("project-wide discovery does not merge containers from different conversations", async () => {
  const { registry, binding } = setup();
  registry.bind("one", binding);
  registry.bind("two", {
    ...binding,
    request: { ...binding.request, sessionId: "other-session" },
  });
  const owners = await registry.scope(binding.owner, {
    projectId: binding.projectId,
    sessionId: binding.request.sessionId,
    runId: "r",
    signal: new AbortController().signal,
  });
  expect(owners).toEqual([registry.get("one")]);
});
