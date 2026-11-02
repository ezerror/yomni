import { expect, it } from "vitest";
import type { RunId, SessionId } from "@anypal/contracts";
import { AgentLoop } from "../../../tools/test-fixtures/default-agent";
import { type ModelAdapter } from "@anypal/contracts";
import { codingFixtures } from "../tools/agent-eval/coding-fixtures";
import {
  codingToolPermissions,
  codingWorkspace,
  parseToolCombination,
} from "../tools/agent-eval/coding-workspace";

const fixture = codingFixtures.find((item) => item.id === "long-log")!;
const context = {
  projectId: "coding-eval",
  workspacePath: "",
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
  messages: [],
  tools: [],
  signal: new AbortController().signal,
};

it("parses an explicit tool combination while preserving the old default", () => {
  expect(parseToolCombination(undefined, false)).toBe("workspace");
  expect(parseToolCombination("workspace", true)).toBe("workspace");
  expect(parseToolCombination("workspace+search", true)).toBe(
    "workspace+search",
  );
  expect(() => parseToolCombination(undefined, true)).toThrow(
    "Invalid tool combination",
  );
  expect(() => parseToolCombination("all", true)).toThrow(
    "Invalid tool combination",
  );
});

it("passes search definitions and guidance to the model, then searches before a bounded read", async () => {
  const workspace = await codingWorkspace(fixture, "workspace+search");
  try {
    let round = 0;
    const model: ModelAdapter = {
      async *stream(request) {
        const ids = request.tools.map((tool) => tool.id);
        expect(ids).toContain("grep_search");
        expect(ids).toContain("filesystem_read");
        expect(request.messages[0]?.content).toContain(
          "Use filename or text search to locate relevant project evidence",
        );
        const toolResults = request.messages.filter(
          (message) => message.role === "tool",
        );
        if (round++ === 0) {
          yield {
            type: "tool-call",
            id: "search",
            name: "grep_search",
            input: { pattern: "exports.timeoutMs", path: "lib" },
          };
        } else if (round === 2) {
          expect(toolResults.at(-1)?.content).toContain(
            '"path":"lib/config.cjs"',
          );
          expect(toolResults.at(-1)?.content).toContain('"line":1');
          yield {
            type: "tool-call",
            id: "read",
            name: "filesystem_read",
            input: { path: "lib/config.cjs", startLine: 1, maxLines: 20 },
          };
        } else {
          expect(toolResults.at(-1)?.content).toContain(
            "exports.timeoutMs = config => config.timeoutSeconds;",
          );
          yield { type: "text-delta", text: "Evidence located." };
        }
        yield { type: "completed" };
      },
    };
    const executor = await workspace.openExecutor({
      projectId: context.projectId,
      sessionId: context.sessionId,
      runId: context.runId,
      signal: context.signal,
      workspacePath: workspace.root,
    });
    const events = [];
    for await (const event of new AgentLoop({
      model,
      executor,
      collectPromptSections: workspace.collectPromptSections,
    }).run({
      ...context,
      workspacePath: workspace.root,
    }))
      events.push(event);
    expect(
      events
        .filter((event) => event.type === "tool-started")
        .map((event) => event.call.name),
    ).toEqual(["grep_search", "filesystem_read"]);
    expect(events.at(-1)?.type).toBe("completed");
  } finally {
    await workspace.close();
  }
});

it("hides search definitions and guidance when disabled or not granted", async () => {
  const disabled = await codingWorkspace(fixture, "workspace");
  const ungranted = await codingWorkspace(fixture, "workspace+search");
  try {
    const disabledExecutor = await disabled.openExecutor({
      projectId: context.projectId,
      sessionId: context.sessionId,
      runId: context.runId,
      signal: context.signal,
      workspacePath: disabled.root,
    });
    const ungrantedExecutor = await ungranted.openExecutor(
      {
        projectId: context.projectId,
        sessionId: context.sessionId,
        runId: context.runId,
        signal: context.signal,
        workspacePath: ungranted.root,
      },
      codingToolPermissions("workspace"),
    );
    for (const [executor, root] of [
      [disabledExecutor, disabled.root],
      [ungrantedExecutor, ungranted.root],
    ] as const) {
      const request = {
        projectId: context.projectId,
        sessionId: context.sessionId,
        runId: context.runId,
        signal: context.signal,
        workspacePath: root,
      };
      expect(
        executor.definitions(request).map((tool) => tool.id),
      ).not.toContain("grep_search");
      expect(
        (
          await (
            root === disabled.root ? disabled : ungranted
          ).collectPromptSections({
            ...request,
            availableToolIds: executor
              .definitions(request)
              .map((tool) => tool.id),
          })
        )
          .map((section) => section.text)
          .join("\n"),
      ).not.toContain("filename or text search");
    }
  } finally {
    await disabled.close();
    await ungranted.close();
  }
});
