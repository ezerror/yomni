// Run only against a trusted, local Orca source tree. No checkout or download.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startVitest } from "vitest/node";
import {
  acpReasoningOptions,
  currentAcpModel,
  selectAcpModel,
  selectAcpReasoning,
} from "../src/protocols/acp-session.ts";

const source = process.argv[2];
assert(source, "Usage: node tests/orca-protocol-parity.mjs <local-orca-root>");
const canonical = path => path.replaceAll("\\", "/");
const root = canonical(await realpath(source));
const local = canonical(fileURLToPath(new URL("../src/transport/acp/", import.meta.url)));
const reference = [
  {
    test: "src/main/acp/transport/acp-json-rpc-peer.test.ts",
    imports: ["./acp-json-rpc-peer", "./acp-errors"],
  },
  {
    test: "src/main/daemon/transport/framing/testing/ndjson.test.ts",
    imports: ["../../../../../shared/json-stream/main-process-ndjson-framer"],
  },
];
const redirect = new Map();
for (const { test, imports } of reference) {
  for (const id of imports) {
    redirect.set(root + "/" + test + "::" + id, local + id.split("/").at(-1) + ".ts");
  }
}

async function fingerprints() {
  return Promise.all(reference.map(async ({ test }) => ({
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

async function run(target, temp) {
  const report = join(temp, target + ".json");
  const resolved = new Set();
  const transformed = new Set();
  const plugin = {
    name: "compare-acp-transport",
    enforce: "pre",
    resolveId(id, importer) {
      if (target !== "yomni" || !importer) return;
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
  const ctx = await startVitest("test", reference.map(item => item.test), {
    config: false,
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
      // Both sides run under this workspace's Vitest. A source-only reference
      // tree uses the v4 API bundled with this plugin's Zod dependency.
      alias: [
        { find: /^vitest$/, replacement: fileURLToPath(import.meta.resolve("vitest")) },
        { find: /^zod$/, replacement: fileURLToPath(import.meta.resolve(target === "orca" ? "zod/v4" : "zod")) },
      ],
    },
  });
  await ctx.close();
  const result = JSON.parse(await readFile(report, "utf8"));
  const names = [];
  for (const { test, imports } of reference) {
    const file = result.testResults.find(entry => canonical(entry.name) === root + "/" + test);
    assert(file?.assertionResults.length, "Missing tests in " + test);
    for (const item of file.assertionResults) {
      assert.equal(item.status, "passed", target + " " + item.fullName);
      names.push(test + "::" + item.fullName);
    }
    for (const id of imports) {
      const replacement = redirect.get(root + "/" + test + "::" + id);
      const original = canonical(resolve(root, test, "..", id + ".ts"));
      const expected = target === "yomni" ? replacement : original;
      assert(transformed.has(expected), "Did not load " + expected);
      if (target === "yomni") {
        assert(resolved.has(replacement), "Missed test import " + id);
        assert(!transformed.has(original), "Reference implementation leaked into the Yomni run");
      }
    }
  }
  assert.equal(result.testResults.length, reference.length);
  assert.equal(result.numTotalTests, names.length);
  assert.equal(result.success, true);
  return names.sort();
}

const temp = await mkdtemp(join(tmpdir(), "yomni-acp-compare-"));
try {
  const inputs = await fingerprints();
  const baseline = await run("orca", temp);
  const actual = await run("yomni", temp);
  assert.deepEqual(actual, baseline, "Different reference and plugin test cases");
  assert.deepEqual(await fingerprints(), inputs, "Test source changed between runs");
  const fixtures = await replayMenus();
  console.log(JSON.stringify({ matched: actual.length, inputs, targets: [...redirect.values()], fixtures }));
} finally {
  await rm(temp, { recursive: true, force: true });
}
