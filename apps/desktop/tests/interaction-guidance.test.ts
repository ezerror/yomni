import { PromptSectionRegistry } from "../../../packages/agent-host/src/prompt-section-registry";
import { expect, it } from "vitest";
import { readPluginManifest } from "@anypal/plugin-host/testing";
import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";
import { parsePluginManifest } from "@anypal/plugin-host";
import type { RunId, SessionId } from "@anypal/contracts";
import { AgentLoop } from "../../../tools/test-fixtures/default-agent";
import { pluginPath } from "../tools/workspace-paths.mjs";

it.each([true, false])(
  "injects interaction guidance only when the plugin is enabled: %s",
  async (enabled) => {
    const manifest = parsePluginManifest(
      readPluginManifest(pluginPath("interaction")),
    );
    const registry = new ToolRegistry();
    const sections = new PromptSectionRegistry(
      () => enabled,
      (id) => registry.enabled(id),
    );
    sections.register(manifest.id, manifest.promptSections!);
    const text = manifest.promptSections!.find(
      (section) => section.mode === "static",
    )!;
    if (text.mode !== "static") throw new Error("Expected static declaration");
    for (const definition of manifest.tools ?? []) {
      registry.register(manifest.id, {
        definition,
        execute: async () => "unused",
      });
    }
    registry.setEnabled(manifest.id, enabled, true);
    const executor = new ToolExecutor(registry, async () => true);
    let observed = false;
    const loop = new AgentLoop({
      executor,
      collectPromptSections: (request) => sections.collect(request),
      model: {
        async *stream(request) {
          observed = true;
          const policy = request.messages[0]!.content;
          expect(
            request.tools.some((tool) => tool.id === "ask_user_question"),
          ).toBe(enabled);
          expect(policy.includes(text.text)).toBe(enabled);
          if (enabled) {
            expect(policy).toContain(
              "use it whenever you need to ask the user for information",
            );
            expect(policy).toContain("Use free text by omitting options");
            expect(policy).toContain("Wait for the real user response");
          }
          yield { type: "completed" };
        },
      },
    });
    for await (const event of loop.run({
      sessionId: "interaction-guidance" as SessionId,
      runId: "run" as RunId,
      signal: new AbortController().signal,
      tools: [],
      messages: [
        {
          id: "user",
          role: "user",
          content: "帮我整理项目需求",
          createdAt: "2026-10-12T00:00:00.000Z",
        },
      ],
    })) {
      expect(event.type).not.toBe("failed");
    }
    expect(observed).toBe(true);
  },
);
