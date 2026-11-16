import { expect, it } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  CommandsClient,
  COMMANDS_QUERY_CONTRACT,
  COMMANDS_INVOCATIONS_CONTRACT,
  COMMANDS_READ_PERMISSION,
  COMMANDS_INVOKE_PERMISSION,
} from "@yomni/plugin-sdk/commands";
import type { PluginContext } from "@yomni/contracts";
import {
  commandsSource,
  COMMANDS_OWNER,
} from "../src/main/platform/commands-source";

it("invokes published menu and native commands through ordinary services with optional data scope", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const seen: {
    projectId?: string;
    sessionId: string;
    locale: string;
    value?: unknown;
  }[] = [];
  const controller = new AbortController();
  try {
    runtime.add(
      commandsSource({
        list: (scope) => runtime.commands.list(scope.projectId ?? ""),
        executeMenu: (input, scope) =>
          runtime.commands.execute(
            input.id,
            scope.projectId,
            scope.sessionId ?? "",
            {
              signal: scope.signal,
              ...(input.locale ? { locale: input.locale } : {}),
            },
          ),
        execute: (input, scope) =>
          runtime.commands.executeHost(
            input.id,
            input.input,
            {
              ...(scope.projectId ? { projectId: scope.projectId } : {}),
              sessionId: scope.sessionId ?? "",
              runId: "user-interface",
              signal: scope.signal,
              ...(input.workspacePath
                ? { workspacePath: input.workspacePath }
                : {}),
            },
            {
              id: "native-view",
              sessionId: scope.sessionId ?? "",
              locale: input.locale ?? "en",
            },
          ),
      }),
    );
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.actions",
        name: "Actions",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [],
        contributions: ["commands"],
        declarations: {
          provides: {
            commands: [
              {
                id: "example.actions.open",
                title: "Open",
                accountMenu: { title: "Open" },
                inputSchema: { type: "object", additionalProperties: false },
                requiredPermissions: [],
              },
            ],
          },
        },
      }),
      load: async () => ({
        activate: async () => ({
          commands: [
            {
              id: "example.actions.open",
              title: "Open",
              accountMenu: { title: "Open" },
              inputSchema: { type: "object", additionalProperties: false },
              requiredPermissions: [],
              run: async (_input, execution) => {
                seen.push({
                  ...(execution.context.projectId
                    ? { projectId: execution.context.projectId }
                    : {}),
                  sessionId: execution.context.sessionId,
                  locale: execution.request.locale,
                });
              },
            },
          ],
        }),
      }),
    });
    runtime.commands.register(
      "yomni.host.example",
      [
        {
          id: "yomni.host.example.echo",
          title: "Echo",
          inputSchema: { type: "object" },
          requiredPermissions: [],
          run: async (input, execution) => ({
            input,
            path: execution.context.workspacePath,
            projectId: execution.context.projectId,
            sessionId: execution.context.sessionId,
          }),
        },
      ],
      controller.signal,
      true,
    );
    let context!: PluginContext;
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.ui",
        name: "UI",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [COMMANDS_READ_PERMISSION, COMMANDS_INVOKE_PERMISSION],
        declarations: {},
        consumes: {
          query: { ...COMMANDS_QUERY_CONTRACT, autoBind: true },
          invocations: { ...COMMANDS_INVOCATIONS_CONTRACT, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          context = host;
        },
      }),
    });
    await runtime.reconcile(
      new Set([COMMANDS_OWNER, "example.actions", "example.ui"]),
    );
    expect(
      runtime.list().map((item) => [item.manifest.id, item.state, item.error]),
    ).toEqual([
      [COMMANDS_OWNER, "active", undefined],
      ["example.actions", "active", undefined],
      ["example.ui", "active", undefined],
    ]);
    const client = new CommandsClient(
      {
        query: context.services!.query!,
        invocations: context.services!.invocations!,
      },
      { sessionId: "session-only" },
    );
    expect((await client.list()).map((item) => item.id)).toEqual([
      "example.actions.open",
    ]);
    await client.executeMenu({ id: "example.actions.open", locale: "en" });
    expect(seen).toEqual([{ sessionId: "session-only", locale: "en" }]);
    expect(
      await client.execute({
        id: "yomni.host.example.echo",
        input: { value: 7 },
        workspacePath: "C:/chosen",
      }),
    ).toEqual({
      input: { value: 7 },
      path: "C:/chosen",
      projectId: undefined,
      sessionId: "session-only",
    });
    await runtime.reconcile(new Set([COMMANDS_OWNER, "example.ui"]));
    expect(await client.list()).toEqual([]);
    await expect(
      client.executeMenu({ id: "example.actions.open" }),
    ).rejects.toThrow("unavailable");
  } finally {
    controller.abort();
    await runtime.close();
  }
});
