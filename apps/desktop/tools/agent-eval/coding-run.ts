import { randomUUID } from "node:crypto";
import { AgentLoop } from "./runtime";
import { ToolExecutor } from "@anypal/agent-host";
import { type ModelAdapter } from "@anypal/contracts";
import type {
  ChatMessage,
  ContextCheckpoint,
  RunId,
  SessionId,
  TokenUsage,
} from "../../../../packages/contracts/src/index";
import { ModelLimitError } from "@anypal/contracts";
import type { CodingFixture } from "./coding-fixtures";
import {
  codingToolPermissions,
  codingWorkspace,
  type CodingToolCombination,
} from "./coding-workspace";

export async function runCodingFixture(
  fixture: CodingFixture,
  mode: "full-history" | "compacted",
  makeModel: (stage: number) => ModelAdapter,
  toolCombination: CodingToolCombination = "workspace",
) {
  const workspace = await codingWorkspace(fixture, toolCombination);
  const sessionId = randomUUID() as SessionId;
  const history: ChatMessage[] = [];
  let checkpoint: ContextCheckpoint | undefined;
  const calls: {
    elapsedMs: number;
    summary: boolean;
    usage?: TokenUsage;
    interrupted: boolean;
  }[] = [];
  const tools: { name: string; signature: string; failed: boolean }[] = [];
  const availableTools = new Set<string>();
  const stages = [];
  const started = performance.now();
  let compactions = 0;
  try {
    for (const [stageIndex, stage] of fixture.stages.entries()) {
      workspace.setStage(stageIndex);
      if (fixture.longHistory) {
        history.push({
          id: randomUUID(),
          role: "assistant",
          content:
            "Previous inspection found no approved changes. Preserve the task and inspect actual files; old notes are not evidence of completion.",
          createdAt: "",
        });
        for (let i = 0; i < 8; i++)
          history.push({
            id: randomUUID(),
            role: "assistant",
            content:
              `Historical inspection ${stageIndex}.${i}: ` +
              "Asset inventory reviewed. This batch contains no evidence relevant to the current bug. ".repeat(
                55,
              ),
            createdAt: "",
          });
      }
      history.push({
        id: randomUUID(),
        role: "user",
        content: stage.instruction,
        createdAt: "",
      });
      const adapter = makeModel(stageIndex);
      const observed: ModelAdapter = {
        async *stream(request) {
          const at = performance.now();
          const entry: {
            elapsedMs: number;
            summary: boolean;
            usage?: TokenUsage;
            interrupted: boolean;
          } = {
            elapsedMs: 0,
            summary: request.messages[0]?.id === "handoff-policy",
            interrupted: true,
          };
          calls.push(entry);
          try {
            if (request.messages[0]?.id !== "handoff-policy")
              for (const tool of request.tools) availableTools.add(tool.id);
            for await (const event of adapter.stream(request)) {
              if (event.type === "completed") {
                entry.interrupted = false;
                if (event.usage) entry.usage = event.usage;
              }
              yield event;
            }
          } catch (error) {
            if (error instanceof ModelLimitError && error.recovery?.usage)
              entry.usage = error.recovery.usage;
            throw error;
          } finally {
            entry.elapsedMs = Math.round(performance.now() - at);
          }
        },
      };
      let error: string | undefined,
        output = "";
      const pending = new Map<string, number>();
      try {
        for await (const event of new AgentLoop({
          model: observed,
          executor: new ToolExecutor(
            workspace.registry,
            async () => true,
            codingToolPermissions(toolCombination),
          ),
          context: { inputBudget: mode === "compacted" ? 16000 : 2000000 },
          limits: { maxSteps: 16 },
        }).run({
          sessionId,
          runId: randomUUID() as RunId,
          projectId: "coding-eval",
          workspacePath: workspace.root,
          messages: history,
          ...(checkpoint ? { contextCheckpoint: checkpoint } : {}),
          tools: [],
          signal: AbortSignal.timeout(120000),
        })) {
          if (event.type === "text-delta") output += event.text;
          if (event.type === "messages") {
            history.push(...event.messages);
            output = "";
          }
          if (event.type === "context-compacted") {
            checkpoint = event.checkpoint;
            compactions++;
          }
          if (event.type === "tool-started") {
            pending.set(event.call.id, tools.length);
            tools.push({
              name: event.call.name,
              signature: JSON.stringify([event.call.name, event.call.input]),
              failed: false,
            });
          }
          if (event.type === "tool-finished") {
            const index = pending.get(event.message.toolCallId!);
            if (index !== undefined) {
              try {
                tools[index]!.failed = Boolean(
                  JSON.parse(event.message.content).error,
                );
              } catch {
                tools[index]!.failed = true;
              }
            }
          }
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
      if (output)
        history.push({
          id: randomUUID(),
          role: "assistant",
          content: output,
          createdAt: "",
        });
      const acceptance = await workspace.checks();
      stages.push({
        stage: stageIndex + 1,
        accepted: acceptance.passed,
        violations: acceptance.violations,
        ...(error ? { error } : {}),
        ...(acceptance.passed ? {} : { diagnostics: acceptance.output }),
      });
      if (error || !acceptance.passed) break;
    }
    const usage = calls.reduce(
      (sum, call) => ({
        inputTokens: sum.inputTokens + (call.usage?.inputTokens ?? 0),
        outputTokens: sum.outputTokens + (call.usage?.outputTokens ?? 0),
        cacheReadTokens:
          sum.cacheReadTokens + (call.usage?.cacheReadTokens ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    );
    return {
      fixture: fixture.id,
      toolCombination,
      availableTools: [...availableTools].sort(),
      snapshotHash: workspace.snapshotHash,
      mode,
      passed:
        stages.length === fixture.stages.length &&
        stages.every((stage) => stage.accepted && !stage.error),
      stages,
      elapsedMs: Math.round(performance.now() - started),
      compactions,
      modelCalls: calls.length,
      calls,
      reportedUsage: usage,
      callsWithoutUsage: calls.filter((call) => !call.usage).length,
      toolCalls: tools.length,
      toolErrors: tools.filter((tool) => tool.failed).length,
      repeatedToolCalls:
        tools.length - new Set(tools.map((tool) => tool.signature)).size,
      toolNames: tools.map((tool) => tool.name),
      toolTrace: tools.map((tool) => ({
        name: tool.name,
        input: JSON.parse(tool.signature)[1],
        failed: tool.failed,
      })),
    };
  } finally {
    await workspace.close();
  }
}

/** Deterministic oracle driver, only for exercising the harness, never a model score. */
export function scriptedCodingModel(
  fixture: CodingFixture,
  stage: number,
): ModelAdapter {
  let round = 0;
  return {
    async *stream(request) {
      if (request.messages[0]?.id === "handoff-policy") {
        yield {
          type: "text-delta",
          text: "Historical inventory has no additional requirements. Preserve original user instructions and current file state; verify using fixture_test.",
        };
      } else if (round++ === 0) {
        for (const [path, content] of Object.entries(
          fixture.stages[stage]!.solution,
        ))
          yield {
            type: "tool-call",
            id: randomUUID(),
            name: "filesystem_create",
            input: { path, content, overwrite: true },
          };
      } else if (round === 2)
        yield {
          type: "tool-call",
          id: randomUUID(),
          name: "fixture_test",
          input: {},
        };
      else
        yield { type: "text-delta", text: "Fixture implementation completed." };
      yield { type: "completed" };
    },
  };
}
