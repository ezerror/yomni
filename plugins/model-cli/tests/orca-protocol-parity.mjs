// Run only against a trusted, local Orca source tree. No checkout or download.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createVitest, startVitest } from "vitest/node";
import { approvedSuites } from "../../../tools/orca-parity/bindings.mjs";
import { compareIncrementalHistory, compareKimiHistory, comparePairedHistory } from "./orca-incremental-history.mjs";
import { compareCursor } from "./orca-cursor.mjs";
import { compareVendorAcp } from "./orca-vendor-acp.mjs";
import { replayOpenCodeTurns } from "./orca-opencode-turns.mjs";
import { compareGrokTurns } from "./orca-grok-turns.mjs";
import { compareGrokTasks } from "./orca-grok-tasks.mjs";
import { compareAcpInstructions } from "./orca-acp-instructions.mjs";
import { compareCodexChildren } from "./orca-codex-children.mjs";
import { compareCodexOpening } from "./orca-codex-open.mjs";
import { compareCodexReplies } from "./orca-codex-replies.mjs";
import { comparePiBlocks } from "./orca-pi-blocks.mjs";
import { comparePiBranches } from "./orca-pi-branches.mjs";
import { compareCodexJournal } from "./orca-codex-journal.mjs";
import { replayCodexLineage } from "./orca-codex-lineage.mjs";
import { replayAcpWorker } from "./orca-acp-workers.mjs";
import { compareSharedInputs } from "./orca-shared-inputs.mjs";
import { openCodeToolFormat } from "../src/protocols/acp-tool-format.ts";
import { ClaudeUsageLimits } from "../src/protocols/claude-usage-limits.ts";
import {
  acpReasoningOptions,
  currentAcpModel,
  selectAcpModel,
  selectAcpReasoning,
} from "../src/protocols/acp-session.ts";

const source = process.argv[2];
assert(source, "Usage: node tests/orca-protocol-parity.mjs <local-orca-root> [reference-dependency-root] [--baseline src/...test.ts ...]");
const canonical = path => path.replaceAll("\\", "/");
const root = canonical(await realpath(source));
const args = process.argv.slice(3);
const dependencies = args[0]?.startsWith("--") ? root : args.shift() ?? root;
const orcaRequire = createRequire(join(resolve(dependencies), "package.json"));
const referenceModules = resolve(dependencies, "node_modules");
const referenceModule = /^(?:(?:@noble\/hashes|stream-json|stream-chain)\/|(?:smol-toml|zod|diff|jsonc-parser)$)/;
const local = canonical(fileURLToPath(new URL("../src/transport/acp/", import.meta.url)));
const protocol = name => canonical(fileURLToPath(new URL("../src/protocols/" + name + ".ts", import.meta.url)));
const folderTest = "src/main/acp/launch/acp-folder-context-file.test.ts";
// These are explicit skipIf(win32) cases in the upstream file. Fail on
// any other skipped or missing case, and never include skips in matched.
const win32FolderSkips = process.platform === "win32" ? [
  "makes a user-written file that others could read private once it carries the text",
  "makes a file Orca wrote that others could read private once it carries the text",
  "leaves a symlink and its target alone",
  "writes nothing through a linked folder",
  "leaves a dangling symlink alone",
] : [];
const copyTest = "src/main/codex/history/bridges/codex-legacy-session-copy.test.ts";
const win32CopySkips = process.platform === "win32" ? [
  "lets later copies through when an earlier copy can never be linked",
  "leaves a copy alone while a Codex holds its thread lock, and hides it from older builds",
  "never links in a source while a Codex holds its thread in the source home",
  "swaps when one home links its lock folder to the other home",
] : [];
const historyImportTest = "src/main/codex/history/import/codex-history-import.test.ts";
const forkCleanupTest = "src/main/workspaces/cleanup/chat-history/deleted-workspace-codex-history.test.ts";
const allowedSkips = new Map([
  [folderTest, win32FolderSkips],
  [copyTest, win32CopySkips],
  [historyImportTest, process.platform === "win32" || process.getuid?.() === 0 ?
    ["imports the other years when one year folder cannot be read"] : []],
  [forkCleanupTest, process.platform === "win32" ?
    ["deletes every name a rollout has across Codex homes unless any copy ran elsewhere"] : []],
]);
function platformSkips(suites) {
  return suites.flatMap(({test}) => allowedSkips.get(test) ?? []);
}
const shimTest = "src/shared/__tests__/process-host/windows-cmd-shim-resolution.test.ts";
const shimModule = root + "/src/packages/process-host/src/windows-cmd-shim-resolution.ts";
const shimAdapter = canonical(fileURLToPath(new URL("./orca-windows-shim.mjs", import.meta.url)));
// Orca's kill switch and cmd.exe / PATHEXT fallback do not apply to the
// plugin's own Node runtime. Still run all 29 with --baseline.
const shimDifferences = [
  "honours the kill switch",
  "gives up when cmd would resolve `node` to a non-.exe PATHEXT spelling",
  "falls back to cmd.exe when the cached interpreter has been uninstalled",
];
const generated = args[0] === "--baseline" ? [] :
  await approvedSuites(fileURLToPath(new URL("../../../", import.meta.url)), root);
const reference = [
  ...generated,
  {
    test: "src/main/codex/structured/threads/codex-reported-permission-mode.test.ts",
    imports: ["./codex-structured-thread-open"],
    target: protocol("codex-reported-policy"),
  },
  {
    test: "src/main/native-chat/transcript-history/opencode/transcript-opencode-sqlite-query.test.ts",
    imports: ["./transcript-opencode-sqlite-query"],
    target: canonical(fileURLToPath(new URL("./orca-opencode-pages.mjs", import.meta.url))),
  },
  {
    test: "src/shared/agent-hook-listener/reverse-file-region-scan.test.ts",
    imports: ["./reverse-file-region-scan"],
    target: canonical(fileURLToPath(new URL("./orca-transcript-regions.mjs", import.meta.url))),
  },
  ...(process.platform === "win32" ? [{
    test: shimTest, imports: ["@orca/process-host/windows-cmd-shim-resolution"], target: shimAdapter,
  }] : []),
  {
    test: "src/shared/agent-hook-listener/providers/claude/transcripts/claude-transcript-reply-model.test.ts",
    imports: ["./claude-transcript-reply-model"],
    target: canonical(fileURLToPath(new URL("./orca-claude-reply.mjs", import.meta.url))),
  },
  {
    test: "src/main/native-chat/transcript-streaming/transcript-stream-lines.test.ts",
    imports: ["./transcript-stream-lines"],
    target: canonical(fileURLToPath(new URL("../src/transcript-lines.ts", import.meta.url))),
  },
  {
    test: "src/main/native-chat/agent-model-catalog/agent-model-catalog-degraded-listing.test.ts",
    imports: ["./agent-model-catalog-store", "../../antigravity/antigravity-model-listing"],
    target: canonical(fileURLToPath(new URL("./orca-model-listings.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault/discovery/session-scanner-root-aliases.test.ts",
    imports: ["../session-scanner"],
    target: canonical(fileURLToPath(new URL("./orca-history-roots.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault-search/indexing/session-search-root-aliases.test.ts",
    imports: ["../storage/session-search-store", "./session-search-index-consumer", "./session-search-pass"],
    target: canonical(fileURLToPath(new URL("./orca-history-roots.mjs", import.meta.url))),
  },
  {
    test: "src/main/acp/discovery/acp-listing-account.test.ts",
    imports: ["./acp-listing-account"],
    target: protocol("acp-listing-account"),
  },
  {
    test: folderTest,
    imports: ["./acp-folder-context-file"],
    target: canonical(fileURLToPath(new URL("./orca-folder-context.mjs", import.meta.url))),
  },
  {
    test: "src/main/acp/session/start/acp-structured-handshake-session-open.test.ts",
    imports: ["../../../cursor/cursor-acp-launch-spec","../../launch/acp-instructions","./acp-structured-handshake"],
    target: canonical(fileURLToPath(new URL("./orca-cursor-opening.mjs", import.meta.url))),
  },
  {
    test: "src/main/acp/timeline/acp-child-sessions.test.ts",
    imports: ["../acp-dialects/opencode-dialect","./acp-timeline-translator"],
    target: canonical(fileURLToPath(new URL("./orca-opencode-children.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault/transcripts/local-log-tail-reader.test.ts",
    imports: ["./local-log-tail-reader"],
    target: canonical(fileURLToPath(new URL("./orca-log-range.mjs", import.meta.url))),
  },
  {
    test: "src/main/codex/structured/catalog/codex-usage-limits.test.ts",
    imports: ["./codex-usage-limits"],
    target: protocol("codex-usage-limits"),
  },
  {
    test: "src/main/acp/acp-dialects/droid-subagents.test.ts",
    imports: ["../timeline/acp-timeline-translator", "./droid-dialect"],
    target: canonical(fileURLToPath(new URL("./orca-droid-subagents.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault/scanners/cursor/session-scanner-cursor-acp-sessions.test.ts",
    imports: ["../../session-scanner"],
    target: canonical(fileURLToPath(new URL("./orca-cursor-history.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault/scanners/claude/session-scanner-claude-unicode-scope.test.ts",
    imports: ["../../session-scanner"],
    target: canonical(fileURLToPath(new URL("./orca-workspace-scope.mjs", import.meta.url))),
  },
  {
    test: "src/main/ai-vault/parsing/session-scanner-jsonl-reader.test.ts",
    imports: ["./session-scanner-jsonl-reader"],
    target: canonical(fileURLToPath(new URL("./orca-jsonl-reader.mjs", import.meta.url))),
  },
  {
    test: "src/main/acp/acp-dialects/antigravity-dialect.test.ts",
    imports: ["./antigravity-dialect", "../../antigravity/antigravity-model-listing"],
    target: protocol("antigravity-acp"),
  },
  {
    test: "src/main/claude/structured/journal/claude-usage-limits.test.ts",
    imports: ["./claude-usage-limits"],
    target: protocol("claude-usage-limits"),
  },
  {
    test: "src/main/claude/structured/startup/claude-structured-init-proof.test.ts",
    imports: ["./claude-structured-init-proof"],
    target: protocol("claude-startup"),
  },
  ...["", "-deadline"].map(suffix => ({
    test: "src/main/claude/transcripts/claude-tool-return-without-request" + suffix + ".test.ts",
    imports: ["./claude-tool-return-without-request"],
    target: protocol("claude-tool-return-without-request"),
  })),
  {
    test: "src/main/acp/transport/acp-json-rpc-peer.test.ts",
    imports: ["./acp-json-rpc-peer", "./acp-errors"],
  },
];
const redirect = new Map();
redirect.set(root + "/src/packages/process-host/src/spawn-resolution.ts::./windows-cmd-shim-resolution", shimAdapter);
// The record writers share a module with an unrelated Orca parsing helper.
// Keep the actual writers, fail if a fixture tries to parse with that helper.
redirect.set(root + "/src/main/ai-vault-search/indexing/session-search-transcript-fixtures.ts::../../ai-vault/parse-cache/session-scanner-parse-cache",
  canonical(fileURLToPath(new URL("./orca-history-roots.mjs", import.meta.url))));
// The deadline test replaces the file reader with a hung read. Resolve that
// mock against the loader used by the implementation under test as well.
redirect.set(root + "/src/main/claude/transcripts/claude-tool-return-without-request-deadline.test.ts::./claude-transcript-tail-text",
  protocol("claude-transcript-tail-text"));
for (const { test, imports, target } of reference) {
  for (const id of imports) {
    redirect.set(root + "/" + test + "::" + id, target ?? local + id.split("/").at(-1) + ".ts");
  }
}

redirect.set(root + "/src/main/acp/acp-dialects/antigravity-dialect.test.ts::../../antigravity/antigravity-model-listing",
  canonical(fileURLToPath(new URL("./orca-agy-listing.mjs", import.meta.url))));
redirect.set(root + "/src/main/native-chat/agent-model-catalog/agent-model-catalog-degraded-listing.test.ts::../../antigravity/antigravity-model-listing",
  canonical(fileURLToPath(new URL("./orca-agy-listing.mjs", import.meta.url))));

// Replay the recorded input, never the provider's projection code. The plugin
// stores a cancelled tool result where Orca keeps an interrupted tool-call row.
async function replayCodex() {
  const project = await createVitest("test", {
    root: fileURLToPath(new URL("../", import.meta.url)), config: false, cache: false, watch: false,
  });
  const reports = [];
  try {
    const { readCodexHistory } = await project.import("/src/protocols/codex-history-items.ts");
    const { recordMessages, restoreRecordMessages } = await project.import("@yomni/plugin-sdk/conversation-records");
    for (const [label, count, failed, cancelled, duration] of [
      ["a", 4, 1, 1, 21244], ["b", 3, 1, 2, 11362], ["r24", 1, 0, 1, 7678], ["c", 3, 0, 0, 12035],
    ]) {
      const file = "codex-rollout-" + label + "-" + (label === "r24" ? "0.166.0" : "0.162.1") + ".jsonl";
      const path = join(root, "src/main/codex/__fixtures__", file);
      const bytes = await readFile(path);
      const id = JSON.parse(bytes.toString("utf8").split("\n", 1)[0]).payload.id;
      const turns = await readCodexHistory(path, id, new AbortController().signal);
      const messages = [...turns.values()].flat();
      const restored = restoreRecordMessages(recordMessages(messages));
      const tools = restored.filter(message => message.role === "tool");
      const cancelledTools = tools.filter(tool => tool.outcome === "cancelled");
      const failedTools = tools.filter(tool => tool.outcome === "failed");
      assert.equal(tools.length, count, file);
      assert.equal(cancelledTools.length, cancelled, file + " interrupted");
      assert.equal(failedTools.length, failed, file + " failed");
      for (const tool of cancelledTools) {
        assert.equal(tool.commandOutcome, undefined);
        assert.equal(tool.content, "");
      }
      if (failed) assert.deepEqual(failedTools[0].commandOutcome, { exitCode: 7, durationMs: label === "a" ? 0 : 11872 });
      assert(restored.some(message => message.turnDurationMs === duration), file + " duration");
      if (label === "b") {
        const earlier = turns.get("01a1b0e1-897d-73e0-b910-5b854abbfcb7");
        assert(earlier?.some(m => m.toolCallId === "codex:exec-b421ed59-e65b-4311-acc8-685624133938" && m.outcome === "cancelled"));
      }
      if (label === "c") {
        const calls = restored.flatMap(m => m.toolCalls ?? []);
        assert.deepEqual(calls.slice(0, 2).map(call => call.input.changes[0].diff),
          ["before\n", "@@ -1 +1 @@\n-before\n+after\n"]);
        assert.equal(calls[2].input.displayCommand, "cat codex-exec-import-sample.txt");
        assert.equal(calls[2].cliActivity?.kind, "file-read");
        assert(calls[2].cliActivity.path.endsWith("/run/workspace/codex-exec-import-sample.txt"));
        assert.equal(tools[2].content, "after\n");
      }
      reports.push({ file, sha256: createHash("sha256").update(bytes).digest("hex"), count, failed, cancelled });
    }
    return { recordings: reports, lineage: await replayCodexLineage(root, temp, project) };
  } finally {
    await project.close();
  }
}

async function fingerprints(suites = reference) {
  return Promise.all(suites.map(async ({ test }) => ({
    test,
    sha256: createHash("sha256").update(await readFile(join(root, test))).digest("hex"),
  })));
}

// These are recorded menus, separate from the unmodified Vitest suites.
async function replayMenus() {
  const read = async name =>
    JSON.parse(await readFile(join(root, "src/main/acp/fixtures", name), "utf8"));
  const recorded = await read("opencode-v2.0.21-model-efforts.json");
  const original = { ...recorded.new, sessionId: "menu-probe" };
  const calls = [];
  const rpc = {
    async request(method, params) {
      assert.equal(method, "session/set_config_option");
      assert.equal(params.sessionId, original.sessionId);
      calls.push(params);
      if (params.configId === "effort") return {};
      assert.equal(params.configId, "model");
      assert(Object.hasOwn(recorded, params.value));
      return recorded[params.value];
    },
  };
  const menus = Object.entries(recorded).filter(([key]) => key !== "version");
  assert(menus.length >= 4);
  for (const [key, snapshot] of menus) {
    const session = key === "new" ? original : await selectAcpModel(rpc, original, key);
    const expected = snapshot.configOptions.find(item => item.id === "effort");
    assert.equal(currentAcpModel(session), snapshot.configOptions.find(item => item.id === "model").currentValue);
    const options = expected?.options.map(item => item.value) ?? [];
    assert.deepEqual(acpReasoningOptions(session).map(item => item.id), options);
    for (const level of options) {
      await selectAcpReasoning(rpc, session, level);
      assert.deepEqual(calls.at(-1), { sessionId: original.sessionId, configId: "effort", value: level });
    }
  }
  const fixed = await read("omp-v17-windows-new-no-model.json");
  const count = calls.length;
  assert.equal(await selectAcpModel(rpc, fixed, "default"), fixed);
  assert.equal(calls.length, count);
  return { modelMenus: menus.length, writes: count, noModelSetter: true };
}

// Continue past the receipt to verify the actual child outcome.
async function replayOpenCode(acpTool, openCodeActivity) {
  const samples = [];
  for (const [name, expected] of Object.entries({
    foreground: ["DONE"], rerun: ["FIRST", "SECOND"], background: [], close: [], stop: [],
  })) {
    const file = "opencode-v2-subagent-" + name + ".jsonl";
    const raw = await readFile(join(root, "src/main/acp/fixtures", file), "utf8");
    const messages = raw.trim().split(/\r?\n/).map(line => JSON.parse(line).message);
    const prompt = messages.find(message => message.method === "session/prompt");
    assert(prompt?.params.sessionId);
    const sessionId = prompt.params.sessionId;
    const activity = openCodeActivity.open(sessionId);
    const replies = [];
    const rows = [];
    let trailing = 0;
    let stopReason, parentCount = 0, childCount = 0;
    for (const { method, params, result, id } of messages.slice(messages.indexOf(prompt) + 1)) {
      if (id === prompt.id && result?.stopReason) {
        stopReason = result.stopReason;
        assert.equal(activity.children.finish(stopReason),["background","close"].includes(name),file);
        rows.push(...activity.children.drain());
        continue;
      }
      if (!method || !params || id !== undefined) continue;
      if (method.endsWith("opencode/session/child_update")) {
        childCount++;
        if (stopReason) trailing++;
      }
      activity.observe(method, params);
      rows.push(...activity.children.drain());
      if (method !== "session/update" || params.sessionId !== sessionId) continue;
      const update = params.update;
      if (!update.rawOutput?.metadata?.sessionID) continue;
      const tool = acpTool(update, openCodeToolFormat);
      assert(tool);
      const projected = activity.tool(tool, update);
      parentCount++;
      if (update.rawOutput.metadata.status === "completed") replies.push(projected.output);
      else assert.deepEqual(projected, tool, "Overwrote an unconfirmed child in " + file);
    }
    assert(childCount > 0);
    assert.equal(parentCount, Math.max(1, expected.length));
    assert.equal(stopReason, name === "stop" ? "cancelled" : "end_turn");
    assert.deepEqual(replies, expected, file);
    assert.equal(activity.children.waiting,false,file);
    if (name==="foreground") {
      assert(rows.some(e=>e.name==="shell" && e.status==="running"),file);
      assert(rows.some(e=>e.status==="completed"),file);
    }
    if (name==="background" || name==="close") {
      assert(trailing>0,file);
      const task=rows.filter(e=>e.name==="subAgent");
      assert.deepEqual(task.map(e=>e.status),["running",name==="background"?"completed":"failed"]);
      assert.equal(task[0].id,task[1].id);
      assert.equal(task[1].output,name==="background"?"DONE":"");
      assert(rows.some(e=>e.name==="shell"),file);
      assert(!rows.some(e=>e.name.startsWith("Run sleep command: ")),file);
    }
    samples.push({ file, childCount, parentCount, replies: replies.length, stopReason, trailing, childRows:rows.length });
  }
  return samples;
}

// These are recorded streams, not extra copies of Orca unit tests. Check
// attribution separately for every dispatch, including the negative cases.
async function replayClaude(upstream, local) {
  const { ClaudeDispatch } = await local.import("/src/protocols/claude-dispatch.ts");
  const { claudeChildFrame } = await local.import("/src/protocols/claude-startup.ts");
  const { isRootClaudeFrame } = await upstream.import("/src/main/claude/structured/turns/claude-turn-opening.ts");
  const samples = [];
  const captures = {
    "adapter-capture-early-steer": [[0, 1]],
    "adapter-capture-fold": [[0, 1]],
    "adapter-capture-miss": [[0], [1]],
    "adapter-capture-slash-goal": [[0]],
    "lifecycle-capture-auth-failed": [[0]],
    "lifecycle-capture-cancel-async": [[0]],
    "lifecycle-capture-interrupt-lost": [[0]],
  };
  for (const [name, assignments] of Object.entries(captures)) {
    const file = "claude-" + name + ".jsonl";
    const raw = await readFile(join(root, "src/main/claude/__fixtures__", file), "utf8");
    const rows = raw.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const sends = rows.filter(row => row.kind === "dispatch");
    const results = rows.filter(row => row.frame?.type === "result");
    // Keep the original frame and vary only the parent, including the empty
    // legacy id. A nested result must never be treated as a root receipt.
    let parentChecks = 0;
    for (const { frame } of rows) {
      if (!frame) continue;
      const variants = [frame, ...[null, "", "nested"].map(parent_tool_use_id => ({ ...frame, parent_tool_use_id }))];
      for (const variant of variants) {
        assert.equal(!claudeChildFrame(variant), isRootClaudeFrame(variant), file);
        parentChecks++;
      }
    }
    assert(parentChecks > 0);
    if (name === "lifecycle-capture-auth-failed") {
      const limits = new ClaudeUsageLimits();
      for (const { frame } of rows) {
        if (!frame) continue;
        limits.observe(frame);
        if (frame.type === "assistant") limits.assistant(frame);
      }
      assert.deepEqual(limits.failure(results[0].frame), {
        level: "error", operation: "cli.claude.auth", code: "MODEL_CONNECTION_AUTH",
      });
    }
    assert.equal(results.length, assignments.length, file);
    assert.equal(sends.length, /slash-goal|auth-failed/.test(name) ? 1 : 2, file);
    const dispatches = sends.map(row => {
      assert(row.sentUuid && rows[0].providerSessionId);
      return new ClaudeDispatch(rows[0].providerSessionId, row.sentUuid);
    });
    for (const [i, { frame }] of results.entries()) {
      assert.notEqual(frame.uuid, undefined);
      assert.deepEqual(dispatches.flatMap((d, index) => d.matchesResult(frame) ? [index] : []),
        assignments[i], file);
      assert.equal(new ClaudeDispatch(frame.session_id, frame.uuid).matchesResult(frame), false);
      assert.equal(new ClaudeDispatch("another-session", dispatches[0].uuid).matchesResult(frame), false);
    }
    if (name.endsWith("interrupt-lost") || name.endsWith("cancel-async")) {
      const target = dispatches[1];
      const control = rows.find(row => row.kind === "control").request;
      const response = rows.find(row => row.kind === "control-answer").response;
      const init = rows.find(row => row.frame?.subtype === "init").frame;
      const queued = rows.find(row => row.frame?.command_uuid === target.uuid && row.frame.state === "queued");
      assert(queued);
      // The async capture records withdrawal only. Supply the legacy
      // interrupt receipt that routes an older CLI to this control request.
      if (control.subtype === "interrupt") target.observe(init);
      target.observe(queued.frame);
      let matched = 0;
      const disposition = await target.interrupt({
        async request(subtype, params) {
          if (control.subtype !== "interrupt" && subtype === "interrupt") return { still_queued: [target.uuid] };
          assert.deepEqual({ subtype, ...params }, control);
          matched++;
          return response;
        },
      });
      assert.equal(matched, 1);
      assert.equal(disposition, "withdrawn");
    }
    samples.push({ file, sends: sends.length, results: results.length, parentChecks });
  }
  return samples;
}

// Source-to-source samples are separate from the upstream assertion count.
async function replayCatalogs(temp) {
  const projects = [];
  try {
    const processHost = root + "/src/packages/process-host";
    const manifest = JSON.parse(await readFile(processHost + "/package.json","utf8"));
    const upstream = await createVitest("test", { root, config: false, cache: false, watch: false }, {
      esbuild: { tsconfigRaw: "{}" },
      plugins: [{
        name: "orca-reference-dependencies",
        enforce: "pre",
        resolveId(id) {
          if (referenceModule.test(id)) return orcaRequire.resolve(id);
        },
      }],
      resolve: { alias: [
        ...Object.entries(manifest.exports).flatMap(([name, entry]) => entry["orca-source"] ? [{
          find:manifest.name + name.slice(1), replacement:processHost + entry["orca-source"].slice(1),
        }] : []).sort((a,b) => b.find.length - a.find.length),
      ] },
    });
    projects.push(upstream);
    const local = await createVitest("test", {
      root: fileURLToPath(new URL("../", import.meta.url)), config: false, cache: false, watch: false,
    });
    projects.push(local);
    const { parseKiroModelListing } = await upstream.import("/src/main/kiro/kiro-model-listing.ts");
    const { parseKiroModels } = await local.import("/src/adapters/kiro-launch.ts");
    const ids = ["auto", "claude-sonnet-4-5", "claude-opus-4-6[1m]", "gpt-5-1",
      "grok-4-1-fast", "preview-05-20", "preview-10-20", "model-2024-08-06"];
    const samples = [
      JSON.stringify({ models: ids.map(model_id => ({ model_id, model_name: model_id })), default_model: "auto" }),
      '{"models":[{"model_id":"auto"},{"model_id":""}]}',
      '{"models":[{"model_id":"auto","description":3}]}',
      '{"models":[{"model_id":"auto"}],"default_model":false}',
      '{"models":[]}', 'malformed',
    ];
    for (const [index, data] of samples.entries()) {
      const expected = parseKiroModelListing(data).map(m => [m.id, m.label, m.efforts]);
      assert.equal(expected.length, index ? 0 : ids.length);
      assert.deepEqual(parseKiroModels(data).map(m => [m.id, m.name, m.reasoningEfforts]), expected);
    }
    const { parseOpenCodeModelListing } = await upstream.import(
      "/src/main/opencode/model-launch/opencode-model-catalog-listing.ts",
    );
    const { openCodeListing } = await local.import("/src/adapters/opencode-launch.ts");
    const listings = [
      ["vendor/test", JSON.stringify({ name: "Test", variants: { extra_high: {}, default: {} } }, null, 2),
        "vendor/next", JSON.stringify({ variants: { low: {}, "very-high": {} } }, null, 2)].join("\r\n"),
      "vendor/demo — window 1M, compacts at 900K\n{}\nvendor/demo\n{}\nother/model",
      "bad/json\n{\n  bad\n}\nbad/type\n{\n  \"variants\": []\n}\ntruncated/model\n{",
      "diagnostic text\ninvalid/\n/bad\nnot a/model",
    ];
    for (const [index, data] of listings.entries()) {
      const expected = parseOpenCodeModelListing(data).map(m => [m.id, m.label, m.declaredDefaultEffort,
        m.efforts.map(e => [e.value, e.label])]);
      assert.equal(expected.length, [2, 2, 3, 0][index]);
      assert.deepEqual(openCodeListing(data).map(m => [m.id, m.name,
        m.reasoningOptions.find(o => o.isDefault)?.id ?? null,
        m.reasoningOptions.map(o => [o.id, o.label])]), expected);
    }
    return { kiro: { samples: samples.length, labels: ids.length }, opencodeListing: listings.length,
      claude: await replayClaude(upstream, local),
      claudeReply: await (await local.import("/tests/orca-claude-reply.mjs")).compareClaudeReplies(upstream, temp),
      droidTasks: await (await local.import("/tests/orca-droid-subagents.mjs")).compareDroidTasks(upstream),
      piBlocks: await comparePiBlocks(upstream, local),
      piBranches: await comparePiBranches(upstream, local, join(temp, "pi-branches")),
      codexJournal: await compareCodexJournal(upstream,local),
      childSessions:await replayOpenCode((await local.import("/src/protocols/tool-events.ts")).acpTool,
        (await local.import("/src/protocols/opencode-activity.ts")).openCodeActivity),
      openCodeTurns:await replayOpenCodeTurns(root,local,temp),
      grokTurns:await compareGrokTurns(root,upstream,local),
      grokTasks:await compareGrokTasks(upstream,local),
      instructions:await compareAcpInstructions(upstream,local,temp),
      cursor:await compareCursor(upstream,local),
      vendors:await compareVendorAcp(upstream,local),
      codexChildren:await compareCodexChildren(upstream,local),
      codexOpening:await compareCodexOpening(upstream,local),
      codexReplies:await compareCodexReplies(upstream,local),
      kimiHistory:await compareKimiHistory(upstream,local,join(temp,"kimi")),
      pairedHistory:await comparePairedHistory(upstream,local,join(temp,"paired")),
      incrementalHistory:await compareIncrementalHistory(upstream,local,join(temp,"incremental")) };
  } finally {
    await Promise.all(projects.map(project => project.close()));
  }
}

async function run(target, temp, suites = reference) {
  const comparingShims = suites.some(item => item.test === shimTest && item.imports.length);
  const differences = [];
  const report = join(temp, target + ".json");
  const resolved = new Set();
  const transformed = new Set();
  const dependencies = new Map();
  const plugin = {
    name: "compare-cli-protocols",
    enforce: "pre",
    load(id) {
      if (id !== "\0orca-journal-build") return;
      // The Esbuild JS API needs nodePaths explicitly, independent of Vite's aliases.
      return `import { build as compile } from "esbuild";
        export const build = options => compile({ nodePaths:[${JSON.stringify(referenceModules)}], ...options });`;
    },
    async resolveId(id, importer) {
      if (id === "esbuild" && importer === "\0orca-journal-build") return fileURLToPath(import.meta.resolve(id));
      if (args[0] === "--baseline" && id === "esbuild" && importer &&
          canonical(importer) === root + "/src/main/native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture.ts")
        return "\0orca-journal-build";
      if (id === "proper-lockfile" && importer && canonical(importer).startsWith(root + "/"))
        return fileURLToPath(import.meta.resolve(id));
      const workspace = /^@orca\/([a-z0-9-]+)(\/[a-z0-9/-]+)?$/.exec(id);
      if (workspace && importer && canonical(importer).startsWith(root + "/") &&
          !(target === "yomni" && redirect.has(canonical(importer) + "::" + id))) {
        const dir = root + "/src/packages/" + workspace[1];
        const pkg = JSON.parse(await readFile(dir + "/package.json","utf8"));
        const entry = pkg.exports?.["." + (workspace[2] ?? "")]?.["orca-source"];
        if (entry) return canonical(resolve(dir,entry));
      }
      if (referenceModule.test(id) &&
          importer && canonical(importer).startsWith(root + "/"))
        return orcaRequire.resolve(id);
      // Standalone journal suites build their own temporary database workers.
      // Resolve their tooling from the local workspace only on baseline runs.
      if (args[0] === "--baseline" && importer && canonical(importer).startsWith(root + "/") &&
          (["esbuild", "fflate", "yaml"].includes(id) || id.startsWith("@modelcontextprotocol/sdk/")))
        return fileURLToPath(import.meta.resolve(id));
      // Orca assertion helpers stay on Zod 4 on both runs. Yomni's
      // transport keeps its own version, even inside a reference suite.
      if (id === "zod" && importer) {
        return fileURLToPath(import.meta.resolve("zod"));
      }
      if (target !== "yomni" || !importer) return;
      if (id.startsWith(".")) {
        const file = canonical(resolve(importer, "..", id + ".ts"));
        if (!dependencies.has(file)) dependencies.set(file, new Set());
        dependencies.get(file).add(canonical(importer));
      }
      if (id === "orca:transcript-stream" && canonical(importer).endsWith("/orca-jsonl-reader.mjs"))
        return root + "/src/main/native-chat/transcript-filesystem/wsl-transcript-fs-access.ts";
      const path = redirect.get(canonical(importer) + "::" + id);
      if (path) {
        resolved.add(path);
        return path;
      }
    },
    transform(_code, id) {
      transformed.add(canonical(id));
    },
  };
  const ctx = await startVitest("test", suites.map(item => item.test), {
    config: false,
    ...(comparingShims && { testNamePattern: new RegExp("^(?!.*resolveWindowsCmdShim (?:" +
      shimDifferences.map(title => title.replaceAll(".", "\\.")).join("|") + ")$)") }),
    // Match Orca config/vitest.config.ts. Some process fixtures deliberately
    // wait 5 s before cleanup, exactly Vitest's default test deadline.
    testTimeout: 30_000,
    root,
    run: true,
    watch: false,
    cache: false,
    minWorkers: 1,
    maxWorkers: 2,
    reporters: ["default", "json"],
    outputFile: { json: report },
  }, {
    plugins: [plugin],
    esbuild: { tsconfigRaw: "{}" },
    cacheDir: join(temp, target),
    resolve: {
      // Both sides run under this workspace's Vitest.
      alias: [
        { find: /^vitest$/, replacement: fileURLToPath(import.meta.resolve("vitest")) },
      ],
    },
  });
  await ctx.close();
  const result = JSON.parse(await readFile(report, "utf8"));
  const names = [];
  const skipped = [];
  for (const { test, imports } of suites) {
    const file = result.testResults.find(entry => canonical(entry.name) === root + "/" + test);
    assert(file?.assertionResults.length, "Missing tests in " + test);
    if (test === folderTest) assert.equal(file.assertionResults.length, 10);
    if (test === copyTest) assert.equal(file.assertionResults.length, 26);
    if (test === historyImportTest) assert.equal(file.assertionResults.length, 5);
    if (test === forkCleanupTest) assert.equal(file.assertionResults.length, process.platform === "win32" ? 6 : 7);
    if (test === shimTest) assert.equal(file.assertionResults.length, 29);
    for (const item of file.assertionResults) {
      if (comparingShims && test === shimTest && shimDifferences.includes(item.title)) {
        assert.equal(item.status, "skipped");
        differences.push(item.title);
        continue;
      }
      if (item.status === "skipped" && platformSkips([{test}]).includes(item.title)) {
        skipped.push(item.title);
        continue;
      }
      assert.equal(item.status, "passed", target + " " + item.fullName);
      names.push(test + "::" + item.fullName);
    }
    for (const id of imports) {
      const replacement = redirect.get(root + "/" + test + "::" + id);
      const original = test === shimTest ? shimModule : canonical(resolve(root, test, "..", id + ".ts"));
      const expected = target === "yomni" ? replacement : original;
      assert(transformed.has(expected), "Did not load " + expected);
      if (target === "yomni") {
        assert(resolved.has(replacement), "Missed test import " + id);
        assert(!transformed.has(original), "Reference implementation leaked into the Yomni run: " + original +
          " via " + [...(dependencies.get(original) ?? [])].join(", "));
      }
    }
  }
  assert.equal(result.testResults.length, suites.length);
  if (target === "yomni" && suites === reference) {
    for (const module of ["model-listings", "transcript-range", "transcript-lines", "session-history", "session-history-service", "cursor-history",
      "protocols/claude-reply-model","protocols/droid-activity","protocols/opencode-children","protocols/acp-runtime","protocols/cursor-opening-rule","protocols/acp-folder-context"])
      assert(transformed.has(canonical(fileURLToPath(new URL("../src/" + module + ".ts", import.meta.url)))));
  }
  assert.deepEqual(skipped,platformSkips(suites));
  if (comparingShims) {
    assert.deepEqual(differences, shimDifferences);
    if (target === "yomni") {
      for (const name of ["launch", "windows-cli-shim"]) {
        assert(transformed.has(canonical(fileURLToPath(new URL("../src/transport/" + name + ".ts", import.meta.url)))));
      }
    }
  }
  assert.equal(result.numTotalTests, names.length + skipped.length + differences.length);
  assert.equal(result.success, true);
  return names.sort();
}

// Reference-only batches document expected behavior before a Yomni adapter
// exists. Keep the report disjoint from the dual-run "matched" count.
async function baselineOnly(temp, files) {
  const runtime = { node: process.version, sqlite: process.versions.sqlite, platform: process.platform };
  console.log(JSON.stringify({ mode: "orca-only", runtime, suites: files.length }));
  assert(files.length && new Set(files).size === files.length, "Supply distinct Orca test paths");
  const suites = await Promise.all(files.map(async test => {
    assert(/^src\/.+\.test\.[cm]?[tj]sx?$/.test(test) && canonical(await realpath(join(root, test))) === root + "/" + test,
      "Expected a repo-relative Orca test path: " + test);
    return {test, imports:[]};
  }));
  const inputs = await fingerprints(suites);
  // Orca's SQL worker fixtures resolve their entry files relative to cwd.
  const cwd = process.cwd();
  let cases;
  try {
    process.chdir(root);
    cases = await run("orca", temp, suites);
  } finally {
    process.chdir(cwd);
  }
  assert.deepEqual(await fingerprints(suites), inputs, "Reference tests changed while running");
  console.log(JSON.stringify({ mode:"orca-only", runtime, inputs, cases, passed:cases.length,
    platformSkips:platformSkips(suites) }));
}

async function compare(temp, suites = reference) {
  const inputs = await fingerprints(suites);
  const baseline = await run("orca", temp, suites);
  const actual = await run("yomni", temp, suites);
  assert.deepEqual(actual, baseline, "Different reference and plugin test cases");
  assert.deepEqual(await fingerprints(suites), inputs, "Test source changed between runs");
  const fixtures = suites !== reference ? {} : { ...await replayMenus(),
    ...await compareSharedInputs(root, temp, orcaRequire),
    codex: await replayCodex(), ...await replayCatalogs(temp),
    grok: await replayAcpWorker(root, temp, "grok"), opencode: await replayAcpWorker(root, temp, "opencode") };
  const bindings = suites.map(({test, imports}) => ({
    test, generated: generated.some(g => g.test === test),
    targets: imports.map(id => redirect.get(root + "/" + test + "::" + id)),
  }));
  console.log(JSON.stringify({ matched: actual.length, cases: actual, platformSkips:platformSkips(suites),
    shimDifferences: suites.some(s => s.test === shimTest) ? shimDifferences : [], inputs, bindings,
    targets: [...new Set(bindings.flatMap(b => b.targets))], fixtures }));
}

const temp = await mkdtemp(join(tmpdir(), "yomni-acp-compare-"));
try {
  if (args[0] === "--baseline") await baselineOnly(temp, args.slice(1).map(canonical));
  else if (args[0] === "--suite") {
    const requested = new Set(args.slice(1).map(canonical));
    const suites = reference.filter(({ test }) => requested.has(test));
    assert(suites.length && suites.length === requested.size, "Expected registered Orca suite paths");
    await compare(temp, suites);
  }
  else if (args[0] === "--generated" && args.length === 1) await compare(temp, generated);
  else {
    assert(!args.length, "Unexpected option: " + args[0]);
    await compare(temp);
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
