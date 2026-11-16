import { FileCommandService } from "../../src/main/plugins/files/file-command-service";
import { ProcessCommandService } from "../../src/main/processes/process-command-service";
import { backendCommandClient } from "@yomni/plugin-host";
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
import { agentToolsRuntime } from "../../../../tools/test-fixtures/agent-tools-runtime";
import { builtSource } from "../../../../tools/test-fixtures/run-owner";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import {
  TOOL_PROVIDER_CONTRACT,
  TOOL_AUTHORIZATIONS_CONTRACT,
} from "@yomni/contracts/tool-provider";
import {
  AgentSupportClient,
  AGENT_SUPPORT_PROMPTS_CONTRACT,
} from "@yomni/plugin-sdk/agent-support";

import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { CodingFixture } from "./coding-fixtures";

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
      ? (["yomni.fs.read", "yomni.fs.write", "yomni.process.spawn"] as const)
      : (["yomni.fs.read", "yomni.fs.write"] as const),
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
  const lifetime = new AbortController();
  let runtime!: PluginRuntime;
  let files!: FileCommandService;
  let processes!: ProcessCommandService;
  const definition = {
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
  };
  const sources = [
    await builtSource("filesystem"),
    await builtSource("agent-support"),
  ];
  if (toolCombination === "workspace+search")
    sources.push(await builtSource("search"));
  sources.push({
    manifest: parsePluginManifest({
      id: "eval.fixture",
      name: "Fixture tests",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [],
      declarations: {},
      tools: [definition],
      provides: { "eval.fixture.tools": TOOL_PROVIDER_CONTRACT },
      consumes: {
        toolAuthorizations: {
          ...TOOL_AUTHORIZATIONS_CONTRACT,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => ({
      activate: async (host) =>
        toolProviderContributions(host, {
          tools: [
            {
              definition,
              execute: async (_input, context) => checks(context.signal),
            },
          ],
        }),
    }),
  });
  const owner = await agentToolsRuntime({
    root: temporary,
    sources,
    consumerPermissions: [
      ...codingToolPermissions(toolCombination),
      "yomni.agent-support.read",
    ],
    consumes: {
      prompts: { ...AGENT_SUPPORT_PROMPTS_CONTRACT, autoBind: true },
    },
    configure: async (selected) => {
      runtime = selected;
      files = new FileCommandService(
        join(temporary, "grants.json"),
        () => "eval",
      );
      await files.initialize();
      files.register(runtime);
      processes = new ProcessCommandService(runtime, () => lifetime.signal);
      processes.register();
    },
    extensions: [
      {
        context: (entry) => ({
          command: backendCommandClient({
            owner: entry.source.manifest.id,
            activation: entry.controller!.signal,
            registry: runtime.commands,
            serviceContext: () =>
              runtime.currentServiceCall(entry.source.manifest.id),
            callPolicy: () => runtime.currentCallPolicy(),
            resourceSignal: () =>
              AbortSignal.any([
                runtime.lifetime(entry.source.manifest.id).signal,
                lifetime.signal,
              ]),
            onResult: (id, input, result, context, signal) => {
              if (
                id === "yomni.process.start" &&
                context.toolCallId &&
                (input as { mode?: string })?.mode === "pipe"
              )
                processes.bindOperation(
                  (result as import("@yomni/contracts").ProcessSnapshot)
                    .processId,
                  signal,
                );
            },
          }),
        }),
      },
    ],
  });
  await owner.client.setLoadingMode(
    sources.flatMap(
      (source) => source.manifest.tools?.map((tool) => tool.id) ?? [],
    ),
    "resident",
  );
  const support = new AgentSupportClient({
    prompts: owner.host.services!.prompts!,
  });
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
              ELECTRON_RUN_AS_NODE: "1",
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
  return {
    root,
    openExecutor: (
      context: import("@yomni/contracts").ToolContext,
      permissions = codingToolPermissions(toolCombination),
    ) =>
      owner.client.openExecutor(context, {
        restrictions: { permissionBudget: [...permissions] },
      }),
    collectPromptSections: (
      request: import("@yomni/contracts").PromptSectionRequest,
    ) => {
      const { signal, ...data } = request;
      return support
        .withScope({
          signal,
          ...(request.projectId ? { projectId: request.projectId } : {}),
          sessionId: request.sessionId,
        })
        .collectPromptSections(data);
    },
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
      await owner.close();
      await rm(temporary, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
}
