import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ChatMessage, SessionId } from "@anypal/contracts";
import { inspectConversationRuntime } from "./fixtures/conversation-runtime";

let bundleRoot: string;
beforeAll(async () => {
  bundleRoot = await mkdtemp(join(tmpdir(), "df-crash-worker-"));
  await build({
    entryPoints: [resolve("tests/fixtures/execution-crash-worker.ts")],
    outfile: join(bundleRoot, "worker.cjs"),
    platform: "node",
    format: "cjs",
    bundle: true,
    plugins: [
      {
        name: "native-electron-package",
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({
            path: createRequire(import.meta.url).resolve("electron"),
            external: true,
          }));
        },
      },
    ],
    logLevel: "silent",
  });
});
afterAll(async () => {
  await rm(bundleRoot, { recursive: true, force: true, maxRetries: 5 });
});
async function worker(root: string, stage: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(bundleRoot, "worker.cjs"), root, stage],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    let errors = "";
    child.stderr.on("data", (data) => {
      errors += String(data);
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `Crash worker timed out at ${stage}${errors ? `\n${errors}` : ""}`,
        ),
      );
    }, 15000);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code === 1) reject(new Error(errors));
      else resolve(code);
    });
  });
}
async function canonical(root: string, id: SessionId) {
  const owners = await inspectConversationRuntime(root);
  try {
    return await owners.read(id);
  } finally {
    await owners.close();
  }
}

it.each(["dispatch", "effect", "saved", "committed"])(
  "recovers an actual process exit at %s without replaying tools",
  async (stage) => {
    const root = await mkdtemp(join(tmpdir(), "df-crash-case-"));
    try {
      expect(await worker(root, stage)).toBe(73);
      const id = (await readFile(join(root, "id"), "utf8")) as SessionId;
      const interrupted = await canonical(root, id);
      expect(Boolean(interrupted.state?.data.toolExecution)).toBe(
        stage !== "committed",
      );
      const effectsBefore = await readFile(join(root, "effects"), "utf8").catch(
        () => "",
      );
      expect(effectsBefore.trim().split("\n").filter(Boolean)).toHaveLength(
        stage === "dispatch" ? 0 : stage === "committed" ? 2 : 1,
      );
      expect(await worker(root, "resume")).toBe(0);
      expect(
        JSON.parse(await readFile(join(root, "reconciled-run.json"), "utf8"))
          .status,
      ).toBe("interrupted");
      const context = JSON.parse(
        await readFile(join(root, "resumed-context.json"), "utf8"),
      ) as ChatMessage[];
      const results = context.filter((message) => message.role === "tool");
      expect(results.map((message) => message.toolCallId)).toEqual([
        "first",
        "second",
      ]);
      expect(
        context.filter((message) => message.toolCalls?.length),
      ).toHaveLength(1);
      if (stage === "effect" || stage === "dispatch")
        expect(JSON.parse(results[0]!.content).error.code).toBe(
          "EXECUTION_UNKNOWN",
        );
      if (stage === "saved")
        expect(JSON.parse(results[0]!.content)).toEqual({ saved: { file: 1 } });
      if (stage !== "committed")
        expect(JSON.parse(results[1]!.content).error.code).toBe(
          "EXECUTION_NOT_STARTED",
        );
      expect(
        await readFile(join(root, "effects"), "utf8").catch(() => ""),
      ).toBe(effectsBefore);
      expect(
        (await canonical(root, id)).state?.data.toolExecution,
      ).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  25000,
);

it.each([
  ["model-stream", undefined, "interrupted"],
  ["draft-saved", "Persisted partial output", "interrupted"],
  ["draft-saved-slow", "Persisted partial output", "interrupted"],
  ["terminal-saved", "Persisted partial", "completed"],
] as const)(
  "reconciles an actual process exit at %s without duplicating input or output",
  async (stage, recoveredOutput, recoveredStatus) => {
    const root = await mkdtemp(join(tmpdir(), "df-crash-model-"));
    try {
      expect(await worker(root, stage)).toBe(73);
      const id = (await readFile(join(root, "id"), "utf8")) as SessionId;
      const beforeRestart = (await canonical(root, id)).state?.data;
      expect(beforeRestart?.run?.status).toBe(
        stage === "terminal-saved" ? "completed" : "running",
      );
      expect(beforeRestart?.run?.content || undefined).toBe(recoveredOutput);

      expect(await worker(root, "resume")).toBe(0);
      expect(
        JSON.parse(await readFile(join(root, "reconciled-run.json"), "utf8"))
          .status,
      ).toBe(recoveredStatus);
      const context = JSON.parse(
        await readFile(join(root, "resumed-context.json"), "utf8"),
      ) as ChatMessage[];
      expect(
        context.filter(
          (message) =>
            message.role === "user" && message.content === "Perform task",
        ),
      ).toHaveLength(1);
      expect(
        context.filter(
          (message) =>
            message.role === "user" &&
            message.content === "Inspect state and continue",
        ),
      ).toHaveLength(1);
      expect(
        context.filter(
          (message) =>
            message.role === "assistant" && message.content === recoveredOutput,
        ),
      ).toHaveLength(recoveredOutput ? 1 : 0);
      expect(context.filter((message) => message.role === "tool")).toHaveLength(
        0,
      );
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  25000,
);
