import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentToolsRuntime,
  builtOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import { nativeWorkspaceSource } from "../src/main/platform/native-workspace-source";
import { namedUiOwner } from "./fixtures/named-ui-owner";
import { terminalModelPermissions } from "./fixtures/terminal-model-permissions";
import { registerTerminalSurfaceCommands } from "./fixtures/terminal-surface-commands";

it("runs a command through the terminal package and the public tools owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-terminal-standalone-"));
  const account = new AbortController();
  const f = await agentToolsRuntime({
    sources: [
      namedUiOwner("conversation-views"),
      terminalModelPermissions(),
      nativeWorkspaceSource(),
      builtOwnerSource("terminal"),
    ],
    root,
    configure(runtime) {
      new ProcessCommandService(runtime, () => account.signal).register();
      registerTerminalSurfaceCommands(runtime);
    },
  });
  const context = {
    workspacePath: root,
    projectId: "project",
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
  const executor = await f.client.openExecutor(context);
  try {
    const result = JSON.parse(
      await executor.execute(
        {
          id: "standalone",
          name: "terminal_execute",
          input: { command: "echo standalone", description: "test" },
        },
        context,
      ),
    );
    expect(result, JSON.stringify(result)).toMatchObject({ exitCode: 0 });
    expect(result.output).toContain("standalone");
  } finally {
    await executor.close();
    account.abort();
    await f.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
