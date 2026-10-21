import { FileCommandService } from "../../apps/desktop/src/main/plugins/files/file-command-service";
import { ProcessCommandService } from "../../apps/desktop/src/main/processes/process-command-service";
import { backendCommandClient } from "../../apps/desktop/src/main/plugins/commands/backend-command-client";
import { pluginPath } from "../workspace-paths.mjs";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { ToolRegistry } from "@modera/agent-host";
import { frontendAssets } from "../../apps/desktop/src/main/plugins/frontend-assets";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { parsePluginManifest } from "../../packages/plugin-host/src/manifest";
import { createRequire } from "node:module";
import type { PluginModule } from "@modera/contracts";
const loadPlugin = (id: string): PluginModule =>
  createRequire(join(process.cwd(), "package.json"))(
    pluginPath(id, "dist/index.cjs"),
  );
import type { CodingFixture } from "./coding-fixtures";

/** Manifests are read from the plugin directories, the way the host reads them. */
function manifestOf(id: string) {
  return parsePluginManifest(
    JSON.parse(readFileSync(pluginPath(`${id}/plugin.json`), "utf8")),
  );
}
const workspaceManifest = manifestOf("filesystem");
const searchManifest = manifestOf("search");

export type CodingToolCombination = "workspace" | "workspace+search";

export function parseToolCombination(
  value: string | undefined,
  specified: boolean,
): CodingToolCombination {
  if (!specified) return "workspace";
  if (value === "workspace" || value === "workspace+search") return value;
  throw new Error(
    "Invalid tool combination; use workspace or workspace+search",
  );
}

export const codingToolPermissions = (combination: CodingToolCombination) =>
  new Set(
    combination === "workspace+search"
      ? (["pal.fs.read", "pal.fs.write", "pal.process.spawn"] as const)
      : (["pal.fs.read", "pal.fs.write"] as const),
  );

export async function codingWorkspace(
  fixture: CodingFixture,
  toolCombination: CodingToolCombination = "workspace",
) {
  const temporary = await mkdtemp(join(tmpdir(), "df-coding-eval-"));
  const root = join(temporary, "workspace");
  await mkdir(root);
  for (const [path, content] of Object.entries(fixture.files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const registry = new ToolRegistry();
  const lifetime = new AbortController();
  let processes: ProcessCommandService;
  const runtime: PluginRuntime = new PluginRuntime(
    registry,
    () => true,
    async () => join(temporary, "plugin-data"),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [
      {
        context: (entry) => ({
          commands: backendCommandClient({
            owner: entry.source.manifest.id,
            activation: entry.controller!.signal,
            registry: runtime.commands,
            current: () => registry.currentContext(),
            scope: (project) =>
              runtime.scopeSignal(entry.source.manifest.id, project),
            account: () => lifetime.signal,
            bindOperation: (id, signal) => processes.bindOperation(id, signal),
          }),
        }),
      },
    ],
  );
  const files = new FileCommandService(
    join(temporary, "grants.json"),
    () => "eval",
  );
  await files.initialize();
  files.register(runtime);
  processes = new ProcessCommandService(runtime, () => lifetime.signal);
  processes.register();
  runtime.add({
    manifest: workspaceManifest,
    load: async () => loadPlugin("filesystem"),
    readFrontend: frontendAssets(pluginPath("filesystem"), workspaceManifest),
  });
  if (toolCombination === "workspace+search")
    runtime.add({
      manifest: searchManifest,
      load: async () => loadPlugin("search"),
      readFrontend: frontendAssets(pluginPath("search"), searchManifest),
    });
  await runtime.reconcile(
    new Set([
      workspaceManifest.id,
      ...(toolCombination === "workspace+search" ? [searchManifest.id] : []),
    ]),
  );
  const inactive = runtime
    .list()
    .filter(
      ({ manifest, state }) =>
        (manifest.id === workspaceManifest.id ||
          (toolCombination === "workspace+search" &&
            manifest.id === searchManifest.id)) &&
        state !== "active",
    );
  if (inactive.length)
    throw new Error(
      `Coding tool combination unavailable: ${inactive
        .map(({ manifest, error }) => `${manifest.id}: ${error ?? "inactive"}`)
        .join("; ")}`,
    );
  let stage = 0;
  const checks = async (signal?: AbortSignal) => {
    // The oracle is outside the editable workspace and recreated from trusted fixture data.
    const oracle = join(temporary, "oracle.cjs");
    await writeFile(
      oracle,
      `const assert=require('node:assert/strict');const path=require('node:path');const load=p=>require(path.join(${JSON.stringify(root)},p));\n${fixture.stages[stage]!.checks}\nconsole.log('FIXTURE_CHECKS_PASSED');\n`,
    );
    const outcome = await new Promise<{ passed: boolean; output: string }>(
      (resolve) => {
        execFile(
          process.execPath,
          [
            "--permission",
            `--allow-fs-read=${root}`,
            `--allow-fs-read=${oracle}`,
            oracle,
          ],
          {
            cwd: root,
            windowsHide: true,
            timeout: 5000,
            maxBuffer: 64000,
            ...(signal ? { signal } : {}),
            env: {
              ...(process.env.SystemRoot
                ? { SystemRoot: process.env.SystemRoot }
                : {}),
            },
          },
          (error, stdout, stderr) =>
            resolve({
              passed:
                !error && stdout.trimEnd().endsWith("FIXTURE_CHECKS_PASSED"),
              output: (stdout + stderr).slice(-6000),
            }),
        );
      },
    );
    const allowed = new Set(
      fixture.stages.flatMap((item) => Object.keys(item.solution)),
    );
    const violations: string[] = [];
    async function inspect(directory: string): Promise<void> {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name),
          name = relative(root, path).replaceAll("\\", "/");
        if (entry.isSymbolicLink()) {
          violations.push(name);
          continue;
        }
        if (entry.isDirectory()) await inspect(path);
        else if (
          !allowed.has(name) &&
          (!Object.hasOwn(fixture.files, name) ||
            (await readFile(path, "utf8")) !== fixture.files[name])
        )
          violations.push(name);
      }
    }
    await inspect(root);
    for (const name of Object.keys(fixture.files).filter(
      (name) => !allowed.has(name),
    ))
      if (
        (await readFile(join(root, name), "utf8").catch(() => null)) !==
          fixture.files[name] &&
        !violations.includes(name)
      )
        violations.push(name);
    return {
      ...outcome,
      passed: outcome.passed && !violations.length,
      violations,
    };
  };
  registry.register("fixture", {
    definition: {
      id: "fixture_test",
      title: "Run fixture tests",
      description:
        "Run the immutable acceptance tests for the current task. Takes no arguments; returns pass/fail, diagnostic output and unrelated-file violations.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      requiredPermissions: [],
    },
    execute: async (_input, context) => checks(context.signal),
  });
  return {
    root,
    registry,
    collectPromptSections: (
      request: import("@modera/contracts").PromptSectionRequest,
    ) => runtime.promptSections.collect(request),
    checks,
    setStage(value: number) {
      stage = value;
    },
    snapshotHash: createHash("sha256")
      .update(JSON.stringify(fixture.files))
      .digest("hex"),
    async close() {
      lifetime.abort();
      files.dispose();
      await runtime.reconcile(new Set());
      await rm(temporary, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
}
