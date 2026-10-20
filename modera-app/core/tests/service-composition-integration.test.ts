import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ToolRegistry } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";

it("loads contract plugins from disk, preserves bindings through enable writes and switches after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-service-binding-"));
  const registry = new ToolRegistry();
  const globalComposition = join(root, "config.yml");
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  let host: PluginService | undefined;
  try {
    const plugins = join(root, "plugins");
    await mkdir(plugins);
    for (const id of ["example.upper", "example.bracket", "example.consumer"]) {
      const directory = join(plugins, id);
      await mkdir(directory);
      const consumer = id === "example.consumer";
      const descriptor = { contract: "example.text", apiVersion: 1 };
      await writeFile(
        join(directory, "plugin.json"),
        JSON.stringify({
          declarations: {},
          id,
          apiVersion: 1,
          version: "1.0.0",
          name: id,
          main: "index.cjs",
          permissions: [],
          ...(consumer
            ? {
                consumes: { text: descriptor },
                tools: [
                  {
                    id: "binding_echo",
                    title: "Echo",
                    description: "Echo",
                    inputSchema: { type: "string" },
                    requiredPermissions: [],
                  },
                ],
              }
            : { provides: { [id + ".text"]: descriptor } }),
        }),
      );
      await writeFile(
        join(directory, "index.cjs"),
        consumer
          ? `exports.activate = async host => ({tools:[{
        definition:{id:'binding_echo',title:'Echo',description:'Echo',inputSchema:{type:'string'},requiredPermissions:[]},
        execute:(input,context)=>host.services.text.call('run',input,context)
      }]});`
          : `exports.activate = async () => ({services:{[${JSON.stringify(id)}+'.text']:{contract:'example.text',apiVersion:1,methods:{run:{call:async text=>${id === "example.upper" ? "String(text).toUpperCase()" : "'['+text+']'"}}}}}});`,
      );
    }
    const configure = async (id: string) =>
      writeFile(
        globalComposition,
        JSON.stringify({
          version: 1,
          profiles: {
            default: {
              plugins: Object.fromEntries(
                ["example.upper", "example.bracket", "example.consumer"].map(
                  (id) => [id, { enabled: true }],
                ),
              ),
              services: {
                "example.consumer": {
                  text: { provider: id, service: id + ".text" },
                },
              },
            },
          },
        }),
      );
    const open = () =>
      new PluginService(
        join(root, "prefs.json"),
        join(root, "storage"),
        registry,
        [],
        { pluginDirectories: [plugins], globalComposition },
      );
    await configure("example.upper");
    host = open();
    await host.initialize();
    expect(
      host.list("").plugins.every((plugin) => plugin.state === "inactive"),
    ).toBe(true);
    expect(registry.entries()).toHaveLength(0);
    for (const id of ["example.upper", "example.bracket", "example.consumer"])
      await host.setEnabled(id, null, true);
    expect(
      host.list("").plugins.every((plugin) => plugin.state === "active"),
    ).toBe(true);
    expect(
      await registry
        .entries()
        .find((tool) => tool.contribution.definition.id === "binding_echo")!
        .contribution.execute("hello", context),
    ).toBe("HELLO");
    expect(host.dump()).toHaveProperty(["serviceBindings", "example.consumer"]);
    await host.close();
    host = undefined;
    await configure("example.bracket");
    host = open();
    await host.initialize();
    expect(
      host.list("").plugins.every((plugin) => plugin.state === "active"),
    ).toBe(true);
    expect(
      await registry
        .entries()
        .find((tool) => tool.contribution.definition.id === "binding_echo")!
        .contribution.execute("hello", context),
    ).toBe("[hello]");
    await host.setEnabled("example.bracket", null, false);
    expect(
      registry
        .entries()
        .some((tool) => tool.contribution.definition.id === "binding_echo"),
    ).toBe(false);
  } finally {
    await host?.close();
    const inside = relative(resolve(tmpdir()), resolve(root));
    if (
      inside.startsWith("..") ||
      isAbsolute(inside) ||
      !inside.startsWith("modera-service-binding-")
    )
      throw new Error("Unsafe fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
