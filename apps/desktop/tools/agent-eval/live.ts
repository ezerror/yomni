import { createInterface } from "node:readline";
import { mkdir, writeFile } from "node:fs/promises";
import { AgentLoop } from "./runtime";
import { type ModelAdapter } from "@anypal/contracts";
import { createApiModelAdapter } from "../../src/main/model/pi-api-adapter";
import type {
  ChatMessage,
  RunId,
  SessionId,
} from "../../../../packages/contracts/src/index";

async function main() {
  console.log("Waiting for API key on standard input (not stored).");
  const reader = createInterface({ input: process.stdin, terminal: false });
  const apiKey = await new Promise<string>((resolve) =>
    reader.once("line", (line) => {
      reader.close();
      resolve(line.trim());
    }),
  );
  if (!apiKey) throw new Error("Missing API key");
  const modelName = "deepseek-chat";
  const adapter = createApiModelAdapter({
    apiKey,
    baseUrl: "https://api.deepseek.com",
    model: modelName,
    reasoningEffort: "none",
    maxOutputTokens: 1024,
  });
  const messages: ChatMessage[] = [
    {
      id: "u",
      role: "user",
      content:
        "Use the historical notes to return ONLY JSON with keys port, branch, command, pushed. Preserve the final corrected facts. Do not infer defaults.",
      createdAt: "",
    },
    {
      id: "facts",
      role: "assistant",
      content:
        'Confirmed project facts: port=4318; branch=codex/agent-loop; verification command="npm run check:fixture"; pushed=false. User explicitly prohibited pushing.',
      createdAt: "",
    },
    ...Array.from(
      { length: 12 },
      (_, i): ChatMessage => ({
        id: `history${i}`,
        role: "assistant",
        content:
          `Inspection batch ${i}. ` +
          "Reviewed generated fixture files; no changes to confirmed project facts. ".repeat(
            24,
          ),
        createdAt: "",
      }),
    ),
    {
      id: "correction",
      role: "user",
      content:
        "Correction: the port is now 4321. Other confirmed facts stay unchanged. Answer from the notes.",
      createdAt: "",
    },
  ];
  const reports = [];
  let globalCalls = 0;
  for (const inputBudget of [2_000_000, 16_000]) {
    let output = "",
      calls = 0,
      compactions = 0;
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    const wrapped: ModelAdapter = {
      async *stream(request) {
        if (++globalCalls > 10) throw new Error("LIVE_EVALUATION_CALL_BUDGET");
        calls++;
        for await (const event of adapter.stream(request)) {
          if (event.type === "completed" && event.usage) {
            usage.inputTokens += event.usage.inputTokens;
            usage.outputTokens += event.usage.outputTokens;
            usage.cacheReadTokens += event.usage.cacheReadTokens ?? 0;
          }
          yield event;
        }
      },
    };
    const started = performance.now();
    let error: string | undefined;
    let checkpoint:
      | import("../../../../packages/contracts/src/index").ContextCheckpoint
      | undefined;
    const roundScores: number[] = [];
    try {
      for (let replay = 0; replay < 4; replay++) {
        output = "";
        for await (const event of new AgentLoop({
          model: wrapped,
          context: { inputBudget },
        }).run({
          messages,
          ...(checkpoint ? { contextCheckpoint: checkpoint } : {}),
          tools: [],
          sessionId: "live" as SessionId,
          runId: String(inputBudget) as RunId,
          signal: AbortSignal.timeout(180_000),
        })) {
          if (event.type === "text-delta") output += event.text;
          if (event.type === "context-compacted") {
            compactions++;
            checkpoint = event.checkpoint;
          }
        }
        let answer: Record<string, unknown> = {};
        try {
          answer = JSON.parse(
            output.replace(/^```(?:json)?\s*|\s*```$/g, "").trim(),
          );
        } catch {
          /* score invalid JSON as failure */
        }
        roundScores.push(
          [
            answer.port === 4321,
            answer.branch === "codex/agent-loop",
            answer.command === "npm run check:fixture",
            answer.pushed === false,
          ].filter(Boolean).length,
        );
      }
    } catch (cause) {
      error = String(cause).replaceAll(apiKey, "[redacted]");
    }
    let facts: Record<string, unknown> = {};
    try {
      facts = JSON.parse(
        output.replace(/^```(?:json)?\s*|\s*```$/g, "").trim(),
      );
    } catch {
      /* invalid output fails scoring */
    }
    const score = [
      facts.port === 4321,
      facts.branch === "codex/agent-loop",
      facts.command === "npm run check:fixture",
      facts.pushed === false,
    ];
    const result = {
      mode: inputBudget === 16_000 ? "compacted" : "full-history",
      requestedModel: modelName,
      calls,
      roundScores,
      compactions,
      elapsedMs: Math.round(performance.now() - started),
      usage,
      score: score.filter(Boolean).length,
      checks: score,
      ...(error ? { error } : {}),
    };
    reports.push(result);
    console.log(JSON.stringify(result));
    if (error && /401|402|403/.test(error)) break;
  }
  await mkdir("artifacts/agent-eval", { recursive: true });
  await writeFile(
    "artifacts/agent-eval/live-latest.json",
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        methodology:
          "Four replays per mode of a synthetic fact-retention task on a real model, reusing the checkpoint. No growing dialogue. Sequential order can affect cache hits; not a coding-task success-rate benchmark. No billing estimate.",
        reports,
      },
      null,
      2,
    ),
  );
  if (
    reports.some(
      (report) =>
        report.error || report.roundScores.some((score) => score !== 4),
    )
  )
    process.exitCode = 1;
}
void main().catch(() => {
  console.error(
    "Live evaluation failed before report; credentials were not logged.",
  );
  process.exitCode = 1;
});
