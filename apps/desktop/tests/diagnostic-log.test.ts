import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  readdir,
  readFile,
  writeFile,
  appendFile,
  unlink,
  rmdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { DiagnosticLog } from "../src/main/infrastructure/diagnostic-log";
import { diagnosticsSource } from "../src/main/platform/diagnostics-source";
import { DiagnosticsClient } from "@yomni/plugin-sdk";

const dirs: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), "yomni-diag-"));
  dirs.push(path);
  return path;
}
afterEach(async () => {
  for (const path of dirs.splice(0)) {
    for (const file of await readdir(path)) await unlink(join(path, file));
    await rmdir(path);
  }
});
it("keeps chat text, paths, credentials and unexpected fields out of disk and zip", async () => {
  const path = await root();
  const log = new DiagnosticLog(path, "1.2.3");
  const privateText = "PRIVATE-message-canary";
  const error = Object.assign(new Error(privateText), {
    code: privateText,
    stack: "Error: " + privateText + "\n at C:/private/user/file.js:123:12",
  });
  const client = new DiagnosticsClient({
    async call(_method, input) {
      await log.record("chat", input as never);
    },
  });
  await client.failure("conversation.detail", error, 2);
  const file = join(path, (await readdir(path))[0]!);
  const raw = await readFile(file, "utf8");
  expect(raw).not.toContain(privateText);
  expect(raw).not.toContain("private/user");
  expect(JSON.parse(raw)).toMatchObject({
    source: "chat",
    operation: "conversation.detail",
    attempt: 2,
    frames: ["123:12"],
    code: "Other",
  });
  await appendFile(
    file,
    JSON.stringify({ ...JSON.parse(raw), message: privateText }) + "\n{partial",
  );
  await writeFile(join(path, "unrelated.txt"), privateText);
  const zip = await JSZip.loadAsync(await log.archive(1));
  expect(Object.keys(zip.files)).toHaveLength(3);
  expect(
    JSON.parse(await zip.file("report.json")!.async("text")),
  ).toMatchObject({
    errors: 2,
    groups: [{ count: 2, example: { operation: "conversation.detail" } }],
  });
  for (const entry of Object.values(zip.files))
    expect(await entry.async("text")).not.toContain(privateText);
  expect(
    JSON.parse(await zip.file("system.json")!.async("text")),
  ).toMatchObject({ count: 2, skipped: 1, version: "1.2.3" });
  await log.clear();
  expect(await readdir(path)).toEqual(["unrelated.txt"]);
});
it("serializes writes, limits bytes and enforces retention and selected time ranges", async () => {
  let time = Date.UTC(2026, 11, 15, 12, 20);
  const log = new DiagnosticLog(
    await root(),
    "test",
    { maxBytes: 900, chunkBytes: 300, days: 7 },
    () => time,
  );
  await Promise.all(
    Array.from({ length: 30 }, () =>
      log.record("desktop", { level: "info", operation: "app.start" }),
    ),
  );
  const stats = await log.summary();
  expect(stats.bytes).toBeLessThanOrEqual(900);
  expect(stats.files).toBeGreaterThan(1);
  time += 2 * 3600000;
  await log.record("desktop", { operation: "app.stop", level: "info" });
  const count = async (hours: 1 | 24) =>
    JSON.parse(
      await (await JSZip.loadAsync(await log.archive(hours)))
        .file("system.json")!
        .async("text"),
    ).count;
  expect(await count(1)).toBe(1);
  expect(await count(24)).toBeGreaterThan(1);
  time += 8 * 86400000;
  expect((await log.summary()).files).toBe(0);
});
it("separates recording and management permissions, rejects arbitrary request fields and preserves cancellation", async () => {
  const log = new DiagnosticLog(await root(), "test");
  const source = diagnosticsSource(log, {
    async save() {
      return { saved: false };
    },
    async open() {},
  });
  const module = await source.load();
  const contribution = await module.activate({} as never);
  const methods = contribution!.services!["yomni.diagnostics.events"]!.methods!;
  expect(methods.record!.requiredPermissions).toEqual([
    "yomni.diagnostics.record",
  ]);
  expect(methods.export!.requiredPermissions).toEqual([
    "yomni.diagnostics.manage",
  ]);
  const ctx = { caller: "demo", signal: new AbortController().signal } as never;
  await expect(async () =>
    methods.record!.call(
      { operation: "sample", level: "info", message: "private" },
      ctx,
    ),
  ).rejects.toThrow();
  for (const rpcCode of ["-32603", null, -32700.5, 2147483648, -2147483649]) {
    await expect(async () => methods.record!.call({
      operation: "cli.acp.open", level: "error", rpcCode,
    }, ctx)).rejects.toThrow();
  }
  await expect(async () =>
    methods.export!.call({ hours: 2 }, ctx),
  ).rejects.toThrow();
  expect(await methods.export!.call({ hours: 24 }, ctx)).toEqual({
    saved: false,
  });
  await expect(
    new DiagnosticsClient({
      call: async () => {
        throw new Error("revoked");
      },
    }).failure("sample", new Error()),
  ).resolves.toBeUndefined();
});

it("persists a final crash marker synchronously without writing sensitive strings", async () => {
  const path = await root();
  const log = new DiagnosticLog(path, "1.0");
  log.fatal(new TypeError("private input"));
  await log.record("demo", { operation: "sk-private-token", level: "warn" });
  const raw = await readFile(join(path, (await readdir(path))[0]!), "utf8");
  expect(raw).toContain("main.uncaught");
  expect(raw).toContain("TypeError");
  expect(raw).not.toContain("private");
});

it("falls back to legacy diagnostic fields for a host that predates numeric RPC errors", async () => {
  const calls: unknown[] = [];
  const client = new DiagnosticsClient({
    async call(_method, input) {
      calls.push(input);
      if ("rpcCode" in (input as object)) throw new Error("legacy input");
    },
  });
  const event = { operation: "cli.codex.resume", level: "error" as const, code: "CLI_SESSION_OPEN_FAILED" };
  await client.record({ ...event, rpcCode: -32603 });
  expect(calls).toEqual([{ ...event, rpcCode: -32603 }, event]);
});
