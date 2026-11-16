import { ResourceLifetime } from "@yomni/plugin-host";
import { expect, it } from "vitest";
import type { PluginContext, PluginModule } from "@yomni/contracts";
import type { DesktopPluginContext } from "@yomni/contracts/desktop-entry";
import { yomni } from "../../../packages/plugin-sdk/src/yomni";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { definePlugin } from "../../../packages/plugin-sdk/src/registration";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";

function context(id: string, signal: AbortSignal): PluginContext {
  return {
    lifetime: new ResourceLifetime(),
    pluginId: id,
    signal,
    storagePath: "unused",
    grantedPermissions: new Set(),
    command: () => ({ execute: async () => id }),
    config: { read: async () => ({ values: { owner: id } }) },
  } as unknown as PluginContext;
}

it("retains the immutable module owner in native callbacks outside an async scope", async () => {
  const result = await build({
    stdin: {
      contents: `import { yomni, yomni } from './../../packages/plugin-sdk/src/yomni';
        import { bindPluginModule } from './../../packages/plugin-sdk/src/yomni-binding';
        export const activate = bindPluginModule({activate(){}}).activate;
        export const nativeCallback = () => yomni.config.read();
        export const renamedCallback = () => yomni.config.read();
        export const sameFacade = yomni === yomni;`,
      resolveDir: resolve("."),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
  });
  const instantiate = () => {
    const module = { exports: {} as any };
    new Function("module", "exports", "require", result.outputFiles[0]!.text)(
      module,
      module.exports,
      createRequire(import.meta.url),
    );
    return module.exports;
  };
  const first = instantiate(),
    second = instantiate();
  const stopped = new AbortController();
  await first.activate(context("example.first", stopped.signal));
  await second.activate(
    context("example.second", new AbortController().signal),
  );
  expect(await first.nativeCallback()).toMatchObject({
    values: { owner: "example.first" },
  });
  expect(await second.nativeCallback()).toMatchObject({
    values: { owner: "example.second" },
  });
  expect(first.sameFacade).toBe(true);
  expect(await first.renamedCallback()).toEqual(await first.nativeCallback());
  stopped.abort(new Error("disabled"));
  expect(() => first.nativeCallback()).toThrow("disabled");
  expect(() => first.renamedCallback()).toThrow("disabled");
});

it("binds imported yomni to each plugin callback and async continuation", async () => {
  const implementation: PluginModule = {
    async activate() {
      return {
        commands: [
          {
            id: "example.read",
            title: "read",
            requiredPermissions: [],
            inputSchema: { type: "object" },
            async run() {
              const before = yomni.pluginId;
              await new Promise((resolve) => setTimeout(resolve, 5));
              return {
                before,
                after: yomni.pluginId,
                command: await yomni.command.execute("example.command", {}),
              };
            },
          },
        ],
      };
    },
  };
  const left = new AbortController(),
    right = new AbortController();
  const first = await bindPluginModule(implementation).activate(
    context("example.left", left.signal),
  );
  const second = await bindPluginModule(implementation).activate(
    context("example.right", right.signal),
  );
  const run = (value: typeof first) =>
    value!.commands![0]!.run!({}, {} as never);
  const [a, b] = await Promise.all([run(first), run(second)]);
  expect(a).toEqual({
    before: "example.left",
    after: "example.left",
    command: "example.left",
  });
  expect(b).toEqual({
    before: "example.right",
    after: "example.right",
    command: "example.right",
  });
  left.abort(new Error("disabled"));
  await expect(run(first)).rejects.toThrow("disabled");
  expect(await run(second)).toMatchObject({ after: "example.right" });
  expect(() => yomni.pluginId).toThrow("only available");
});

it("registers through imported yomni without a setup argument or manual client", async () => {
  const module = bindPluginModule(
    definePlugin(() => {
      yomni.command.register({
        id: "example.read",
        title: "read",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async () => yomni.pluginId,
      });
    }),
  );
  const result = await module.activate(
    context("example.owner", new AbortController().signal),
  );
  expect(await result!.commands![0]!.run!({}, {} as never)).toBe(
    "example.owner",
  );
});

it("does not proxy native signal or permission set identity", async () => {
  const native = context("example.owner", new AbortController().signal);
  await bindPluginModule({
    async activate() {
      expect(yomni.signal).toBe(native.signal);
      expect(yomni.grantedPermissions).toBe(native.grantedPermissions);
      AbortSignal.any([yomni.signal]);
    },
  }).activate(native);
});

it("keeps the lifetime signal readable for cleanup after cancellation", async () => {
  const controller = new AbortController();
  await bindPluginModule({
    async activate() {
      controller.abort(new Error("disabled"));
      expect(yomni.signal.aborted).toBe(true);
      expect(yomni.pluginId).toBe("example.owner");
      expect(() => yomni.config).toThrow("disabled");
    },
  }).activate(context("example.owner", controller.signal));
});

it("preserves native resource identity and permits closing after plugin stop", async () => {
  const controller = new AbortController();
  let listener: ((message: unknown) => void) | undefined;
  let resource: Awaited<
    ReturnType<NonNullable<DesktopPluginContext["desktopWindows"]>["open"]>
  >;
  const observed: string[] = [];
  let closed = false;
  const handle = {
    update: async () => {},
    close: async () => {
      closed = true;
    },
    onMessage: (callback: (message: unknown) => void) => {
      listener = callback;
      return () => {};
    },
  };
  const native = {
    ...context("example.window", controller.signal),
    desktopWindows: { open: async () => handle },
  } satisfies DesktopPluginContext;
  await bindPluginModule({
    async activate(context: DesktopPluginContext) {
      expect(Reflect.get(yomni, "desktopWindows")).toBeUndefined();
      expect(Reflect.get(yomni, "context")).toBeUndefined();
      resource = await context.desktopWindows!.open({
        id: "test",
        title: "test",
        html: "",
        width: 100,
        height: 100,
      });
      expect(resource).toBe(handle);
      resource.onMessage(() => observed.push("received"));
    },
  }).activate(native);
  listener!({ type: "test" });
  expect(observed).toEqual(["received"]);
  controller.abort();
  await resource!.close();
  expect(closed).toBe(true);
});
