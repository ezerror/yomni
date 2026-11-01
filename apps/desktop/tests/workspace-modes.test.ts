import {
  workspaceShellSource,
  WORKSPACE_SHELL_OWNER,
  workspaceModeKinds,
  workspaceModeSlots,
} from "../src/main/plugins/embedded/workspace-modes";
import { describe, expect, it } from "vitest";
import type { PluginSlotSnapshot, ToolContext } from "@anypal/contracts";
import {
  WORKSPACE_MODE_SLOT,
  requiredHostCapabilities,
} from "@anypal/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import {
  appShellSource,
  APP_SHELL_OWNER,
} from "../src/main/plugins/embedded/app-shell";

describe("workspace modes", () => {
  it("admits unrelated providers through the same UI slot with global contributor command scope", async () => {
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

  it("publishes the original project shell as an ordinary UI contribution and asset", async () => {
    const source = appShellSource(() => {});
    expect(
      requiredHostCapabilities(source.manifest)["pal.ui.workspace-mode"],
    ).toBe(1);
    const registry = new SlotRegistry(() => true);
    const declarations = workspaceShellSource.manifest.declarations!;
    registry.register(
      WORKSPACE_SHELL_OWNER,
      declarations.provides!.kinds!,
      declarations.provides!.slots!,
      [],
    );
    registry.register(
      APP_SHELL_OWNER,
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
      title: "Projects",
    });
    const asset = await source.readFrontend!("projects", "projects.js");
    expect(new TextDecoder().decode(asset.body)).toContain(
      "return props.defaultLayout",
    );
  });
});
