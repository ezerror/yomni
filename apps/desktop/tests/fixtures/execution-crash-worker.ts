import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ModelAdapter,
  SessionId,
  ToolDefinition,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import { createToolProvider } from "@anypal/plugin-sdk/tool-provider";
import { createRunOwnerFixture } from "../../../../tools/test-fixtures/run-owner";

async function main() {
  const [root, stage] = process.argv.slice(2) as [string, string];
  let completeDraftReady = false;
  const definition: ToolDefinition = {
    id: "write",
    title: "Write",
    description: "Fixture write",
    inputSchema: { type: "object" },
    requiredPermissions: [],
    workspaceEffects: "none",
    loadingMode: "resident",
  };
  const tools: PluginSource = {
    manifest: {
      id: "test.writer",
      name: "Fixture writer",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [],
      tools: [definition],
      provides: {
        "test.writer.tools": {
          contract: "pal.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "pal.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "test.writer.tools": createToolProvider(host, [
            {
              definition,
              async execute(input) {
                await appendFile(
                  join(root, "effects"),
                  JSON.stringify(input) + "\n",
                );
                if (stage === "effect") process.exit(73);
                return { saved: input };
              },
            },
          ]),
        },
      }),
    }),
  };
  const adapter: ModelAdapter = {
    async *stream(request) {
      if (stage === "resume") {
        await writeFile(
          join(root, "resumed-context.json"),
          JSON.stringify(request.messages),
        );
        yield { type: "text-delta", text: "Review recovered outcomes." };
      } else if (
        [
          "model-stream",
          "draft-saved",
          "draft-saved-slow",
          "terminal-saved",
        ].includes(stage)
      ) {
        if (stage === "draft-saved-slow")
          await new Promise((resolve) => setTimeout(resolve, 350));
        yield { type: "text-delta", text: "Persisted partial" };
        if (["draft-saved", "draft-saved-slow"].includes(stage)) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          completeDraftReady = true;
          yield { type: "text-delta", text: " output" };
        }
      } else {
        yield {
          type: "tool-call",
          id: "first",
          name: "write",
          input: { file: 1 },
        };
        yield {
          type: "tool-call",
          id: "second",
          name: "write",
          input: { file: 2 },
        };
      }
      yield { type: "completed" };
    },
  };
  const h = await createRunOwnerFixture({ root, adapter, sources: [tools] });
  await h.tools.setApprovalMode("full");
  if (stage === "resume")
    await writeFile(
      join(root, "reconciled-run.json"),
      JSON.stringify((await h.workflow.listRuns())[0]),
    );
  const id =
    stage === "resume"
      ? ((await readFile(join(root, "id"), "utf8")) as SessionId)
      : (await h.workflow.create("project")).id;
  if (stage !== "resume") {
    const resource = await h.resources.allocate();
    await h.workflow.setWorkspaceBinding(id, "project", {
      resourceId: resource.id,
      path: resource.path,
    });
  }
  await writeFile(join(root, "id"), id);
  let finish!: () => void, fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const events = h.client.events();
  let ending = false;
  const observing = (async () => {
    for await (const event of events) {
      if (
        (stage === "dispatch" && event.type === "tool.started") ||
        (stage === "saved" && event.type === "tool.finished") ||
        (stage === "committed" && event.type === "run.step.saved") ||
        (stage === "model-stream" && event.type === "model.text.delta") ||
        (["draft-saved", "draft-saved-slow"].includes(stage) &&
          completeDraftReady &&
          event.type === "run.metrics") ||
        (stage === "terminal-saved" && event.type === "run.completed")
      )
        process.exit(73);
      if (event.type === "run.completed") finish();
      if (event.type === "run.failed") fail(new Error(event.message));
    }
  })().catch((error) => {
    if (!ending) throw error;
  });
  try {
    await h.client.start({
      projectId: "project",
      sessionId: id,
      content:
        stage === "resume" ? "Inspect state and continue" : "Perform task",
      selection: h.selection,
    });
    await done;
    ending = true;
    try {
      await events.return?.();
    } catch {
      /* explicit subscription release */
    }
    await observing;
  } finally {
    await h.close();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
