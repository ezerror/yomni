import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SessionEventJournal,
  ToolExecutor,
  ToolRegistry,
} from "@modera/agent-host";
import { type ModelAdapter } from "@modera/contracts";
import type { SessionId } from "@modera/contracts";
import { RunService } from "./default-agent";
import { ConversationService } from "../../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { ModelProfileRepository } from "../../apps/desktop/src/main/infrastructure/model-profile-repository";
import { ModelProfileService } from "../../apps/desktop/src/main/services/model-profile-service";

async function main() {
  const [root, stage] = process.argv.slice(2) as [string, string];
  let completeDraftReady = false;
  const conversations = new ConversationService(
    new JsonConversationRepository(root),
  );
  if (stage === "resume") {
    await conversations.interruptActiveRuns();
    await writeFile(
      join(root, "reconciled-run.json"),
      JSON.stringify((await conversations.listRuns())[0]),
    );
  }
  const models = new ModelProfileService(
    new ModelProfileRepository(join(root, "models.json"), {
      encrypt: (value) => value,
      decrypt: (value) => value,
    }),
  );
  const profile =
    (await models.list())[0] ??
    (await models.save({
      name: "fixture",
      protocol: "openai-chat",
      baseUrl: "https://example.test",
      defaultModel: "fixture",
      models: ["fixture"],
    }));
  const id =
    stage === "resume"
      ? ((await readFile(join(root, "id"), "utf8")) as SessionId)
      : (await conversations.create("project")).id;
  await writeFile(join(root, "id"), id);
  const registry = new ToolRegistry();
  registry.register("test", {
    definition: {
      id: "write",
      title: "write",
      description: "fixture",
      inputSchema: {},
      requiredPermissions: [],
    },
    async execute(input) {
      await appendFile(join(root, "effects"), JSON.stringify(input) + "\n");
      if (stage === "effect") process.exit(73);
      return { saved: input };
    },
  });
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
  const done = new Promise<void>((resolve, reject) => {
    const runs = new RunService(
      conversations,
      models,
      new SessionEventJournal({ list: async () => [], append: async () => {} }),
      (event) => {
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
        if (event.type === "run.completed") resolve();
        if (event.type === "run.failed") reject(new Error(event.message));
      },
      () => adapter,
      new ToolExecutor(registry, async () => true),
    );
    void runs
      .start({
        projectId: "project",
        sessionId: id,
        content:
          stage === "resume" ? "Inspect state and continue" : "Perform task",
        selection: {
          profileId: profile.id,
          model: "fixture",
          reasoningEffort: "none",
        },
      })
      .catch(reject);
  });
  await done;
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
