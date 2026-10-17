import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginUiDescriptor, ToolContext } from "@modera/contracts";
import type { PluginRuntime } from "@modera/plugin-host";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { DefaultProviderStore } from "../apps/desktop/src/main/plugins/navigation/default-provider-store";
import { FileNavigationService } from "../apps/desktop/src/main/plugins/navigation/file-navigation-service";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pal-navigation-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const context = (): ToolContext => ({
  workspacePath: join(directory, "workspace"),
  projectId: "project",
  sessionId: "session",
  runId: "ui",
  signal: new AbortController().signal,
});
const request = { id: "review.panel", sessionId: "session", locale: "en" };
const provider = (id: string) =>
  ({
    id,
    owner: id.split(".")[0],
    slot: "panel",
    accepts: "file",
    launcher: { title: id },
  }) as PluginUiDescriptor;
async function fixture() {
  const file = join(directory, "providers.json");
  const defaults = new DefaultProviderStore(file);
  await defaults.initialize();
  let providers = [provider("one.panel")];
  const open = vi.fn(
    async (
      _provider: PluginUiDescriptor,
      _path: string,
      _context: ToolContext,
    ) => {},
  );
  const choose = vi.fn<ConstructorParameters<typeof FileNavigationService>[3]>(
    async () => undefined,
  );
  const changed = vi.fn();
  const service = new FileNavigationService(
    defaults,
    () => providers,
    open,
    choose,
    changed,
  );
  let enabled = true,
    declared = true;
  const registry = new CommandRegistry(
    () => enabled,
    () => [],
    undefined,
    () => declared,
  );
  service.register({ commands: registry } as unknown as PluginRuntime);
  const run = (scope = context()) =>
    registry.executeBound(
      "review",
      "files.open",
      { path: "src/file.ts" },
      scope,
      request,
      ["files.open"],
    );
  return {
    file,
    defaults,
    service,
    registry,
    run,
    open,
    choose,
    changed,
    providers: (value: PluginUiDescriptor[]) => {
      providers = value;
    },
    enabled: (value: boolean) => {
      enabled = value;
    },
    declared: (value: boolean) => {
      declared = value;
    },
  };
}
describe("default file provider routing", () => {
  it("opens the only provider through both plugin and trusted host command entry", async () => {
    const f = await fixture();
    await f.run();
    await f.registry.executeHost(
      "files.open",
      { path: "src/file.ts" },
      context(),
      request,
    );
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.open.mock.calls[0]).toMatchObject([
      { id: "one.panel" },
      join(directory, "workspace", "src/file.ts"),
      { projectId: "project", sessionId: "session" },
    ]);
    expect(f.choose).not.toHaveBeenCalled();
  });
  it("asks for multiple providers, persists choice and switches future opens", async () => {
    const f = await fixture();
    f.providers([provider("one.panel"), provider("two.panel")]);
    f.choose.mockResolvedValue({ id: "two.panel", remember: true });
    await f.run();
    expect(f.open.mock.calls[0]?.[0]).toMatchObject({ id: "two.panel" });
    const reloaded = new DefaultProviderStore(f.file);
    await reloaded.initialize();
    expect(reloaded.get("files.open")).toBe("two.panel");
    await f.service.select("one.panel", context());
    await f.run();
    expect(f.open.mock.calls[1]?.[0]).toMatchObject({ id: "one.panel" });
    expect(f.choose).toHaveBeenCalledTimes(1);
  });
  it("keeps a missing default and never silently picks another provider", async () => {
    const f = await fixture();
    await f.service.select("one.panel", context());
    f.providers([provider("two.panel")]);
    expect(f.service.snapshot(context()).selected).toBe("one.panel");
    expect(await f.run()).toEqual({ opened: false });
    expect(f.choose).toHaveBeenCalledOnce();
    expect(f.open).not.toHaveBeenCalled();
    await expect(f.service.select("missing.panel", context())).rejects.toThrow(
      "unavailable",
    );
  });
  it("checks availability without executing and rechecks after provider removal", async () => {
    const f = await fixture();
    const check = () =>
      f.registry.isAvailable("review", "files.open", context(), request, [
        "files.open",
      ]);
    expect(check()).toBe(true);
    expect(f.open).not.toHaveBeenCalled();
    f.declared(false);
    expect(check()).toBe(false);
    f.declared(true);
    f.enabled(false);
    expect(check()).toBe(false);
    f.enabled(true);
    f.providers([]);
    expect(check()).toBe(false);
    await expect(f.run()).rejects.toThrow("Command unavailable");
    expect(
      f.registry.isAvailable("review", "missing", context(), request, [
        "missing",
      ]),
    ).toBe(false);
  });
  it("requires an explicit project-capable viewer when no conversation exists", async () => {
    const f = await fixture();
    f.providers([
      { ...provider("project.panel"), scope: "project" },
      { ...provider("session.panel"), scope: "conversation" },
    ]);
    const scope = { ...context(), sessionId: "" };
    expect(f.service.snapshot(scope).providers.map((item) => item.id)).toEqual([
      "project.panel",
    ]);
    await f.run(scope);
    expect(f.open.mock.calls[0]?.[0].id).toBe("project.panel");
  });
  it("does not turn availability or the trusted host API into a permission bypass", async () => {
    const f = await fixture();
    f.registry.register(
      "review",
      [
        {
          id: "review.read",
          title: "Read",
          visibility: "public",
          requiredPermissions: ["fs.read"],
          inputSchema: { type: "object" },
          run: async () => null,
        },
      ],
      new AbortController().signal,
    );
    expect(
      f.registry.isAvailable("review", "review.read", context(), request, [
        "review.read",
      ]),
    ).toBe(false);
    expect(() =>
      f.registry.executeHost("review.read", {}, context(), request),
    ).toThrow("Host command required");
    expect(
      f.registry.isAvailable("review", "files.open", context(), request, []),
    ).toBe(false);
  });
  it("rejects a closed source or revoked provider after the chooser resolves", async () => {
    const f = await fixture();
    f.providers([provider("one.panel"), provider("two.panel")]);
    const controller = new AbortController();
    f.choose.mockImplementation(async () => {
      controller.abort();
      return { id: "two.panel", remember: false };
    });
    await expect(
      f.run({ ...context(), signal: controller.signal }),
    ).rejects.toThrow();
    expect(f.open).not.toHaveBeenCalled();
    f.choose.mockImplementation(async () => {
      f.providers([]);
      return { id: "two.panel", remember: false };
    });
    await expect(f.run()).rejects.toThrow("File provider unavailable");
    expect(f.open).not.toHaveBeenCalled();
  });
});
