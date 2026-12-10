import { describe, expect, it, vi } from "vitest";
import { loadPluginComponent } from "@yomni/ui/plugin-module";
import type { PluginSlotSnapshot, ToolContext } from "@yomni/contracts";
import {
  WORKSPACE_MODE_SLOT,
  requiredHostCapabilities,
} from "@yomni/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
const WORKSPACE_SHELL_OWNER = "yomni.app-shell";

describe("workspace modes", () => {
  it("admits unrelated providers through the same UI slot with global contributor command scope", async () => {
    const packageSource = await builtSource("workbench");
    const workspaceModeKinds =
      packageSource.manifest.declarations!.provides!.kinds!;
    const workspaceModeSlots =
      packageSource.manifest.declarations!.provides!.slots!;
    const available = () => true;
    const registry = new SlotRegistry(available);
    const commands = new CommandRegistry(available);
    const instances = new SlotInstanceService(registry, commands);
    registry.register(
      WORKSPACE_SHELL_OWNER,
      workspaceModeKinds,
      workspaceModeSlots,
      [],
    );
    const lifetime = new AbortController();
    for (const owner of ["example.contacts", "example.research"]) {
      commands.register(
        owner,
        [
          {
            id: `${owner}.list`,
            title: "List",
            readOnly: true,
            requiredPermissions: [],
            inputSchema: { type: "object" },
            run: (_input, execution) => ({
              owner,
              project: execution.context.projectId ?? null,
              session: execution.context.sessionId,
            }),
          },
        ],
        lifetime.signal,
      );
      registry.register(
        owner,
        [],
        [],
        [
          {
            id: `${owner}.mode`,
            target: { slot: WORKSPACE_MODE_SLOT, version: 1 },
            commands: [`${owner}.list`],
            content: {
              title: owner,
              component: { module: "mode", export: "default" },
              props: {},
            },
          },
        ],
      );
    }
    const source = {
      key: "main-window",
      owner: WORKSPACE_SHELL_OWNER,
      context: {
        sessionId: "",
        runId: "",
        signal: lifetime.signal,
      } satisfies ToolContext,
      request: { id: WORKSPACE_MODE_SLOT, sessionId: "", locale: "en" },
    };
    const call = (input: Parameters<SlotInstanceService["call"]>[1]) =>
      instances.call(
        source,
        input,
        async (owner, name) =>
          `export default function ${name}() { return ${JSON.stringify(owner)}; }`,
      );
    const mounted = (await call({
      operation: "mount",
      slot: WORKSPACE_MODE_SLOT,
      context: { locale: "en" },
    })) as { id: string; snapshot: PluginSlotSnapshot };
    expect(mounted.snapshot.mode).toBe("ui");
    expect(mounted.snapshot.contributions.map((item) => item.owner)).toEqual([
      "example.contacts",
      "example.research",
    ]);
    for (const item of mounted.snapshot.contributions) {
      expect(
        await call({
          operation: "invoke",
          mount: mounted.id,
          handle: item.handle,
          command: `${item.owner}.list`,
          input: {},
        }),
      ).toEqual({ owner: item.owner, project: null, session: "" });
      await expect(
        call({
          operation: "invoke",
          mount: mounted.id,
          handle: item.handle,
          command: "other.private",
          input: {},
        }),
      ).rejects.toThrow("not admitted");
      expect(
        await call({
          operation: "module",
          mount: mounted.id,
          handle: item.handle,
        }),
      ).toMatchObject({ export: "default" });
    }
    lifetime.abort();
    await expect(
      call({ operation: "snapshot", mount: mounted.id }),
    ).rejects.toThrow("unavailable");
  });

  it("publishes Projects through its own ordinary mode contribution and asset", async () => {
    const shell = await builtSource("workbench");
    const source = await builtSource("projects");
    expect(
      requiredHostCapabilities(source.manifest)["yomni.ui.workspace-mode"],
    ).toBe(1);
    const registry = new SlotRegistry(() => true);
    const declarations = shell.manifest.declarations!;
    registry.register(
      WORKSPACE_SHELL_OWNER,
      declarations.provides!.kinds!,
      declarations.provides!.slots!,
      [],
    );
    registry.register(
      source.manifest.id,
      [],
      [],
      source.manifest.declarations!.consumes!.slots!,
    );
    const value = registry.resolve(
      WORKSPACE_SHELL_OWNER,
      WORKSPACE_MODE_SLOT,
      { locale: "en" },
      "",
    );
    expect(value.matches[0]?.contribution.content).toMatchObject({
      default: true,
      title: "Yomni Code",
      description: "Build, debug, and manage projects",
      icon: "terminal",
    });
    expect(value.matches[0]?.owner).toBe("yomni.app-projects");
    const asset = await source.readFrontend!("mode", "projects-mode.js");
    const objectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue(
        `data:text/javascript;base64,${Buffer.from(asset.body).toString("base64")}`,
      );
    try {
      const Component = (await loadPluginComponent(
        String(asset.body),
      )) as (props: { defaultLayout: unknown }) => unknown;
      const layout = { contents: "existing layout" };
      expect(Component({ defaultLayout: layout })).toBe(layout);
    } finally {
      objectUrl.mockRestore();
    }
  });
});
