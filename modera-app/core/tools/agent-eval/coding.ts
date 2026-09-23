import { createInterface } from "node:readline";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { codingFixtures } from "./coding-fixtures";
import { runCodingFixture, scriptedCodingModel } from "./coding-run";
import { OpenAiChatAdapter } from "../../apps/desktop/src/main/model/openai-chat-adapter";
import type { ModelAdapter } from "@modera/contracts";
import { parseToolCombination } from "./coding-workspace";

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes("--live");
  const toolsIndex = args.indexOf("--tools");
  const toolCombination = parseToolCombination(
    toolsIndex < 0 ? undefined : args[toolsIndex + 1],
    toolsIndex >= 0,
  );
  const stageCallsIndex = args.indexOf("--stage-calls");
  const maxStageCalls =
    stageCallsIndex < 0 ? 12 : Number(args[stageCallsIndex + 1]);
  if (
    !Number.isSafeInteger(maxStageCalls) ||
    maxStageCalls < 1 ||
    maxStageCalls > 32
  )
    throw new Error("Invalid stage call budget");
  const repeatIndex = args.indexOf("--repeat");
  const repetitions = repeatIndex < 0 ? 1 : Number(args[repeatIndex + 1]);
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 5)
    throw new Error("Invalid repetition count");
  const globalCallsIndex = args.indexOf("--global-calls");
  const maxGlobalCalls =
    globalCallsIndex < 0 ? 72 : Number(args[globalCallsIndex + 1]);
  if (
    !Number.isSafeInteger(maxGlobalCalls) ||
    maxGlobalCalls < 1 ||
    maxGlobalCalls > 256
  )
    throw new Error("Invalid global call budget");
  const caseIndex = args.indexOf("--case");
  const selected = caseIndex < 0 ? "all" : (args[caseIndex + 1] ?? "");
  const selectedCases = new Set(selected.split(",").filter(Boolean));
  const fixtures = codingFixtures.filter(
    (fixture) => selected === "all" || selectedCases.has(fixture.id),
  );
  if (!fixtures.length)
    throw new Error(
      "Unknown fixture; use single-file, multi-file, long-log or staged-context",
    );
  let apiKey = "";
  if (live) {
    console.log(
      `Live coding evaluation: official DeepSeek endpoint, max ${maxGlobalCalls} model calls; waiting for one key line on stdin.`,
    );
    const reader = createInterface({ input: process.stdin, terminal: false });
    apiKey = await new Promise<string>((resolve, reject) => {
      reader.once("line", (line) => {
        resolve(line.trim());
        reader.close();
      });
      reader.once("close", () => reject(new Error("Missing key")));
    });
    if (!apiKey) throw new Error("Missing key");
  }
  const adapter = new OpenAiChatAdapter({
    apiKey,
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    reasoningEffort: "none",
    maxOutputTokens: 1536,
  });
  let globalCalls = 0;
  const reports = [];
  evaluation: for (
    let repetition = 1;
    repetition <= repetitions;
    repetition++
  ) {
    for (const [index, fixture] of fixtures.entries()) {
      const modes =
        (index + repetition - 1 + Number(args.includes("--reverse-order"))) %
          2 ===
        0
          ? (["full-history", "compacted"] as const)
          : (["compacted", "full-history"] as const);
      for (const mode of modes) {
        const result = await runCodingFixture(
          fixture,
          mode,
          (stage) => {
            if (!live) return scriptedCodingModel(fixture, stage);
            let calls = 0;
            return {
              async *stream(request) {
                if (calls >= maxStageCalls || globalCalls >= maxGlobalCalls)
                  throw new Error("CODING_EVAL_CALL_BUDGET");
                calls++;
                globalCalls++;
                yield* adapter.stream(request);
              },
            } satisfies ModelAdapter;
          },
          toolCombination,
        );
        // Reports contain fixture-only diagnostics; credentials must never enter them.
        const safe = JSON.parse(
          JSON.stringify(result).replaceAll(apiKey || "\u0000", "[redacted]"),
        );
        reports.push({ repetition, ...safe });
        console.log(
          JSON.stringify({
            repetition,
            fixture: safe.fixture,
            mode: safe.mode,
            passed: safe.passed,
            calls: safe.modelCalls,
            compactions: safe.compactions,
            elapsedMs: safe.elapsedMs,
            usage: safe.reportedUsage,
            stageErrors: safe.stages.map(
              (stage: { error?: string }) => stage.error ?? null,
            ),
          }),
        );
        await mkdir("artifacts/agent-eval", { recursive: true });
        const report = {
          generatedAt: new Date().toISOString(),
          bundleHash: process.env.MODERA_EVAL_BUNDLE_HASH ?? null,
          runtimeCommit: execFileSync("git", ["rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim(),
          driver: live ? "deepseek-chat" : "scripted-oracle-not-a-model",
          maxOutputTokens: live ? 1536 : null,
          maxStageCalls,
          maxGlobalCalls,
          repetitions,
          toolCombination,
          availableTools: [
            ...new Set(reports.flatMap((item) => item.availableTools)),
          ].sort(),
          methodology:
            "Current production loop with the explicitly recorded tool combination in both modes. Immutable external acceptance tests, fresh fixture per mode and repetition. Small synthetic coding tasks; mode order alternates by fixture and repetition, with an optional initial reversal. No cost or broad accuracy claim. Stream calls are counted, internal HTTP retry attempts are not. Repeated tool signatures include legitimate verification. Long cases inject synthetic historical notes. Node test subprocesses receive no API credentials.",
          reports,
        };
        await writeFile(
          `artifacts/agent-eval/coding-${live ? "live" : "offline"}-latest.json`,
          JSON.stringify(report, null, 2),
        );
        if (
          safe.stages.some((stage: { error?: string }) =>
            /401|402|403|CODING_EVAL_CALL_BUDGET/.test(stage.error ?? ""),
          )
        )
          break;
      }
      if (
        globalCalls >= maxGlobalCalls ||
        reports
          .at(-1)
          ?.stages.some((stage: { error?: string }) =>
            /401|402|403/.test(stage.error ?? ""),
          )
      )
        break evaluation;
    }
  }
  if (reports.some((report) => !report.passed)) process.exitCode = 1;
}
void main().catch((error) => {
  console.error(
    error instanceof Error &&
      (error.message.startsWith("Invalid tool combination;") ||
        error.message.startsWith("Coding tool combination unavailable:"))
      ? error.message
      : "Coding evaluation failed before completion; credentials were not logged.",
  );
  process.exitCode = 1;
});
