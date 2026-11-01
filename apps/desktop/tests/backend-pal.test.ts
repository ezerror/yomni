import { ResourceLifetime } from "@anypal/plugin-host";
import { expect, it } from "vitest";
import type { PluginContext, PluginModule } from "@anypal/contracts";
import type { DesktopPluginContext } from "@anypal/contracts/desktop-entry";
import { pal } from "../../../packages/plugin-sdk/src/pal";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/pal-binding";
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
      contents: `import { pal } from './../../packages/plugin-sdk/src/pal';
        import { bindPluginModule } from './../../packages/plugin-sdk/src/pal-binding';
        export const activate = bindPluginModule({activate(){}}).activate;
        export const nativeCallback = () => pal.config.read();`,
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
  stopped.abort(new Error("disabled"));
  expect(() => first.nativeCallback()).toThrow("disabled");
});

it("binds imported pal to each plugin callback and async continuation", async () => {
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
              const before = pal.pluginId;
              await new Promise((resolve) => setTimeout(resolve, 5));
              return {
                before,
                after: pal.pluginId,
                command: await pal.command.execute("example.command", {}),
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
  expect(() => pal.pluginId).toThrow("only available");
});

it("registers through imported pal without a setup argument or manual client", async () => {
  const module = bindPluginModule(
    definePlugin(() => {
      pal.command.register({
        id: "example.read",
        title: "read",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async () => pal.pluginId,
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
      expect(pal.signal).toBe(native.signal);
      expect(pal.grantedPermissions).toBe(native.grantedPermissions);
      AbortSignal.any([pal.signal]);
    },
  }).activate(native);
});

it("keeps the lifetime signal readable for cleanup after cancellation", async () => {
  const controller = new AbortController();
  await bindPluginModule({
    async activate() {
      controller.abort(new Error("disabled"));
      expect(pal.signal.aborted).toBe(true);
      expect(pal.pluginId).toBe("example.owner");
      expect(() => pal.config).toThrow("disabled");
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
      expect(Reflect.get(pal, "desktopWindows")).toBeUndefined();
      expect(Reflect.get(pal, "context")).toBeUndefined();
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
