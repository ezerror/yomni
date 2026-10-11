import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionId } from "@modera/contracts";
import { ToolRegistry } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { PluginHistoryService } from "../apps/desktop/src/main/services/plugin-history-service";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { builtPlugin } from "./built-plugin";

it("wires the installed memory tool to persisted history and project enablement", async () => {
  const root = await mkdtemp(join(tmpdir(), "memory-history-"));
  // Loaded as an installed plugin: manifest, entry and worker all come from the
  // built package, so the fixture no longer hand-builds the plugin's worker.
  const memory = await builtPlugin("memory");
  const id = memory.source.manifest.id;
  const registry = new ToolRegistry();
  const service = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [memory.source],
    { projects: () => [{ id: "p", path: join(root, "p") }] },
  );
  try {
    const repository = new JsonConversationRepository(join(root, "history"));
    const session = "11111111-1111-4111-8111-111111111111" as SessionId;
    await repository.save({
      id: session,
      projectId: "p",
      title: "Configuration",
      createdAt: "2026-09-14",
      updatedAt: "2026-09-14",
      messages: [
        {
          id: "u",
          role: "user",
          content: "The deployment region is eu-central-1.",
          createdAt: "2026-09-14",
        },
      ],
    });
    service.history = new PluginHistoryService(
      new ConversationService(repository),
    );
    await service.initialize();
    await service.setEnabled(id, "p", true);
    const tool = registry.get("memory_history")!.contribution;
    const context = {
      projectId: "p",
      sessionId: "new-session",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(
      await tool.execute({ action: "search", query: "deployment" }, context),
    ).toMatchObject({ matches: [{ sessionId: session, messageId: "u" }] });
    expect(
      await tool.execute(
        { action: "read", sessionId: session, messageId: "u" },
        context,
      ),
    ).toMatchObject({ text: "The deployment region is eu-central-1." });
    await service.setEnabled(id, "p", false);
    await expect(
      tool.execute({ action: "search", query: "deployment" }, context),
    ).rejects.toThrow("DISABLED");
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
