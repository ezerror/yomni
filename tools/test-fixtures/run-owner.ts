import { createRequire } from "node:module";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { existsSync } from "node:fs";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
  type PluginSource,
} from "@yomni/plugin-host";
import type {
  PluginModule,
  PluginService,
  ServiceCallContext,
  ServiceHandle,
  PluginContext,
} from "@yomni/contracts/plugin";
import type {
  ModelProfile,
  RunId,
  ModelAdapter,
  ModelRequest,
  ChatMessage,
} from "@yomni/contracts";
import {
  runExecutionClient,
  runSchedulingClient,
  type RunExecutionClient,
} from "@yomni/plugin-sdk/run-execution";
import {
  conversationWorkflowClient,
  type ConversationWorkflowClient,
} from "@yomni/plugin-sdk/conversation-workflow";
import {
  runStateClient,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";

import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";

const require = createRequire(resolve("package.json"));
function findPlugins(): string {
  const configured =
    process.env.YOMNI_PLUGINS_DIR;
  if (configured) return resolve(configured);
  let directory = resolve(process.cwd());
  while (true) {
    if (existsSync(join(directory, "plugins/runs/package.json")))
      return join(directory, "plugins");
    const parent = dirname(directory);
    if (parent === directory)
      throw new Error(
        "Run owner fixture requires the workspace plugin directory",
      );
    directory = parent;
  }
}
const pluginRoot = findPlugins();
async function packageDirectory(name: string): Promise<string> {
  const direct = join(pluginRoot, name);
  if (existsSync(join(direct, "package.json"))) return direct;
  const matches: string[] = [];
  for (const entry of await readdir(pluginRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const directory = join(pluginRoot, entry.name);
    if (!existsSync(join(directory, "package.json"))) continue;
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    if (
      pkg.name === name ||
      pkg.name === `@yomni/plugin-${name}` ||
      pkg.yomni?.id === name ||
      pkg.yomni?.id === `yomni.${name}`
    )
      matches.push(directory);
  }
  if (matches.length !== 1)
    throw new Error(
      `Expected one built plugin package for ${name}, found ${matches.length}`,
    );
  return matches[0]!;
}
export async function builtSource(directory: string): Promise<PluginSource> {
  const root = await packageDirectory(directory);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const declaration = JSON.parse(
    await readFile(join(root, "yomni-manifest.json"), "utf8"),
  );
  const manifest = parsePluginPackage(pkg, declaration).manifest;
  return {
    manifest,
    resourcePath: root,
    async readFrontend(name, path) {
      const frontend =
        manifest.hostRenderers?.[name] ?? manifest.frontends?.[name];
      if (!frontend) throw new Error("Choose a declared plugin frontend");
      const base = resolve(root, frontend.root),
        file = resolve(base, path || frontend.entry);
      const inside = relative(base, file);
      if (inside.startsWith("..") || isAbsolute(inside))
        throw new Error(
          "Frontend asset must stay inside its declared directory",
        );
      return {
        body: await readFile(file),
        mime: file.endsWith(".css") ? "text/css" : "text/javascript",
      };
    },
    load: async () => {
      const entry = require.resolve(join(root, "dist/index.cjs"));
      delete require.cache[entry];
      return require(entry) as PluginModule;
    },
  };
}
const profile: ModelProfile = {
  id: "test-profile",
  name: "Example model",
  enabled: true,
  protocol: "openai-chat",
  baseUrl: "https://example.invalid/v1",
  defaultModel: "example",
  models: ["example"],
  hasApiKey: false,
  updatedAt: "2026-11-01T00:00:00.000Z",
};
const selection = {
  profileId: profile.id,
  model: "example",
  reasoningEffort: "none" as const,
};
export async function createRunOwnerFixture(
  options: {
    root?: string;
    runtime?: PluginRuntime;
    adapter?: ModelAdapter;
    resolveProfile?: (id: string) => Promise<ModelProfile>;
    profile?: ModelProfile;
    worktrees?: boolean;
    block?: boolean;
    noSupport?: boolean;
    projection?: boolean;
    execute?: boolean;
    cli?: boolean;
    broadPermissions?: boolean;
    denyPrompt?: string;
    failToolsClose?: boolean;
    blockBeforePrompt?: boolean;
    profileGate?: Promise<void>;
    onProfile?: () => void;
    sources?: readonly PluginSource[];
  } = {},
) {
  const root =
    options.root ?? (await mkdtemp(join(tmpdir(), "yomni-runs-owner-")));
  const selected = new Set(
    options.runtime
      ?.list()
      .filter((entry) => entry.state === "active")
      .map((entry) => entry.manifest.id),
  );
  const runtime =
    options.runtime ??
    new PluginRuntime(
      [],
      (id) => selected.has(id),
      async (owner) => join(root, owner),
    );
  const close = async () => {
    await runtime.close();
    if (options.root) return;
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unexpected fixture cleanup path");
    await rm(root, { recursive: true, force: true });
  };
  for (const name of [
    "conversations",
    "run-state",
    "conversation-workflow",
    "workspaces",
    "agent-tools",
    "default-agent",
    "runs",
    ...(options.worktrees ? ["worktrees"] : []),
  ]) {
    let source = await builtSource(name);
    if (
      options.runtime
        ?.list()
        .some((entry) => entry.manifest.id === source.manifest.id)
    ) {
      selected.add(source.manifest.id);
      continue;
    }
    if (name === "agent-tools" && options.failToolsClose) {
      const load = source.load;
      source.load = async () => {
        const module = await load();
        return {
          ...module,
          activate: async (host) => {
            const value = await module.activate(host);
            const execution = value!.services!["yomni.agent-tools.execution"]!;
            const close = execution.methods.close!;
            return {
              ...value,
              services: {
                ...value!.services,
                "yomni.agent-tools.execution": {
                  ...execution,
                  methods: {
                    ...execution.methods,
                    close: {
                      ...close,
                      call: async (input, context) => {
                        await close.call(input, context);
                        throw new Error("Tool close acknowledgment was lost");
                      },
                    },
                  },
                },
              },
            };
          },
        };
      };
    }
    runtime.add(source);
    selected.add(source.manifest.id);
  }
  const calls: string[] = [];
  const completionBudgets: (readonly string[] | undefined)[] = [];
  const selectedProfile: ModelProfile = options.cli
    ? {
        ...profile,
        connection: {
          kind: "agent",
          adapterId: "codex",
          instanceId: "example",
        },
      }
    : (options.profile ?? profile);
  let opened = 0,
    closed = 0;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const services: Record<string, PluginService> = {
    "test.ports.profiles": {
      contract: "yomni.models.profiles",
      apiVersion: 1,
      methods: {
        resolve: {
          call: async (_input) => {
            options.onProfile?.();
            await options.profileGate;
            return options.resolveProfile
              ? options.resolveProfile((_input as { id: string }).id)
              : selectedProfile;
          },
        },
        list: { call: async () => [selectedProfile] },
        supportsImages: { call: async () => true },
      },
    },
    "test.ports.selection": {
      contract: "yomni.models.selection",
      apiVersion: 1,
      methods: {
        resolve: {
          call: async (input) => ({
            profile: selectedProfile,
            selection: input,
            provider: {
              owner: "test.ports",
              id: "inference",
              kind: "api",
              service: {
                id: "test.ports.inference",
                contract: "yomni.models.inference",
                apiVersion: 1,
              },
            },
          }),
        },
      },
    },
    "test.ports.inference": {
      contract: "yomni.models.inference",
      apiVersion: 1,
      methods: {
        generate: {
          timeoutMs: 120_000,
          call: async () => {
            throw new Error("Use stream");
          },
          async *stream(_input, context) {
            calls.push("model");
            release();
            if (options.adapter) {
              const input =
                _input as import("@yomni/contracts/model-inference").ModelInferenceRequest;
              const current = await state.get(context.sessionId!);
              if (!current?.data.run)
                throw new Error("Model request has no active run");
              const conversation = await workflow.get(
                context.sessionId! as import("@yomni/contracts").SessionId,
              );
              const request: ModelRequest = {
                signal: context.signal,
                sessionId:
                  context.sessionId! as import("@yomni/contracts").SessionId,
                runId: current.data.run.runId,
                messages: input.messages as readonly ChatMessage[],
                tools: input.tools.map((tool) => ({
                  ...tool,
                  title: tool.id,
                  requiredPermissions: [],
                })),
                ...(context.projectId ? { projectId: context.projectId } : {}),
                ...(conversation?.workspaceBinding
                  ? { workspacePath: conversation.workspaceBinding.path }
                  : {}),
                ...(input.maxOutputTokens === undefined
                  ? {}
                  : { maxOutputTokens: input.maxOutputTokens }),
              };
              try {
                yield* options.adapter.stream(request);
              } catch (failure) {
                const error = failure as Error & {
                  state?: string;
                  usage?: unknown;
                  limit?: string;
                  canContinueText?: boolean;
                  acceptance?: string;
                  inputRejection?: string;
                };
                yield {
                  type: "error",
                  error: {
                    kind:
                      error.name === "ModelStreamInterruptedError"
                        ? "interrupted"
                        : error.name === "ModelLimitError"
                          ? "limit"
                          : error.name === "ModelRequestFailedError"
                            ? "request"
                            : error.name === "ModelResponseRefusedError"
                              ? "refused"
                              : "invalid",
                    message: error.message,
                    ...(error.state ? { state: error.state } : {}),
                    ...(error.usage ? { usage: error.usage } : {}),
                    ...(error.limit ? { limit: error.limit } : {}),
                    ...(error.canContinueText ? { canContinueText: true } : {}),
                    ...(error.acceptance
                      ? { acceptance: error.acceptance }
                      : {}),
                    ...(error.inputRejection
                      ? { inputRejection: error.inputRejection }
                      : {}),
                  },
                };
              }
              return;
            }
            yield { type: "text-delta", text: "saved reply" };
            if (options.block)
              await new Promise<void>((resolve) => {
                if (context.signal.aborted) resolve();
                else
                  context.signal.addEventListener("abort", () => resolve(), {
                    once: true,
                  });
              });
            else yield { type: "completed" };
          },
        },
      },
    },
  };
  if (!options.noSupport) {
    for (const group of [
      "context",
      "prompts",
      "hooks",
      "lifecycle",
      "changes",
      "cleanup-catalog",
      "cleanups",
      "observations",
      "workspace-preparation",
    ])
      services[`test.ports.${group}`] = {
        contract: `yomni.agent-support.${group}`,
        apiVersion: 1,
        methods: Object.fromEntries(
          (group === "context"
            ? ["collect"]
            : group === "prompts"
              ? ["collect", "transformPromptDocument"]
              : group === "hooks"
                ? ["beforePrompt"]
                : group === "lifecycle"
                  ? ["runFinished", "sessionCreated"]
                  : group === "changes"
                    ? ["begin", "finish", "dispose"]
                    : group === "cleanup-catalog"
                      ? ["owners", "pendingOwners"]
                      : group === "cleanups"
                        ? ["pending", "deliver"]
                        : group === "workspace-preparation"
                          ? ["plan"]
                          : ["owners", "deliver", "schedule"]
          ).map((method) => [
            method,
            {
              call: async (_input, context) => {
                calls.push(`${group}.${method}`);
                if (group === "changes" && method === "finish")
                  completionBudgets.push(
                    context.callerAuthority?.permissionBudget,
                  );
                if (method === "beforePrompt" && options.blockBeforePrompt)
                  await new Promise<void>((resolve) => {
                    if (context.signal.aborted) resolve();
                    else
                      context.signal.addEventListener(
                        "abort",
                        () => resolve(),
                        { once: true },
                      );
                  });
                if (method === "beforePrompt")
                  return options.denyPrompt
                    ? { allowed: false, reason: options.denyPrompt }
                    : { allowed: true };
                if (method === "transformPromptDocument")
                  return (_input as { blocks: unknown }).blocks;
                if (
                  method === "collect" ||
                  method === "owners" ||
                  method === "pendingOwners" ||
                  method === "finish"
                )
                  return [];
                if (method === "begin") return { id: "capture" };
                if (method === "deliver") return "done";
              },
            },
          ]),
        ),
      };
  }
  const directoryPermissions: string[] = [];
  for (const [id, permissions] of [
    ["yomni.models", ["yomni.models.read", "yomni.models.use"]],
    ...(!options.noSupport
      ? [
          [
            "yomni.agent-support",
            [
              "yomni.agent-support.read",
              "yomni.agent-support.manage",
              "yomni.agent-support.observe",
              "yomni.agent-support.intercept",
            ],
          ],
        ]
      : []),
  ] as [string, string[]][]) {
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions,
        contributions: ["permissions"],
        declarations: {
          provides: {
            permissions: permissions.map((id) => ({
              id,
              title: id,
              description: id,
              scope: "global",
            })),
          },
        },
      }),
      load: async () => ({
        activate: async () => ({
          permissions: permissions.map((id) => ({
            id,
            title: id,
            description: id,
            scope: "global" as const,
          })),
        }),
      }),
    });
    selected.add(id);
  }
  for (const id of ["test.ports", "test.support", "test.support-catalog"]) {
    const offered = Object.fromEntries(
      Object.entries(services)
        .filter(([, service]) =>
          id === "test.ports"
            ? !service.contract.startsWith("yomni.agent-support.")
            : id === "test.support-catalog"
              ? [
                  "yomni.agent-support.cleanup-catalog",
                  "yomni.agent-support.workspace-preparation",
                ].includes(service.contract)
              : service.contract.startsWith("yomni.agent-support.") &&
                ![
                  "yomni.agent-support.cleanup-catalog",
                  "yomni.agent-support.workspace-preparation",
                ].includes(service.contract),
        )
        .map(([key, service]) => [
          key.replace("test.ports.", id + "."),
          service,
        ]),
    );
    if (!Object.keys(offered).length) continue;
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: "Public protocol doubles",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [
          "yomni.models.generate",
          "yomni.runs.observe",
          "yomni.runs.intercept",
          "yomni.runs.interact",
        ],
        contributions: ["services"],
        declarations: {},
        provides: Object.fromEntries(
          Object.entries(offered).map(
            ([key, { contract, apiVersion, transport }]) => [
              key,
              { contract, apiVersion, ...(transport ? { transport } : {}) },
            ],
          ),
        ),
      }),
      load: async () => ({ activate: async () => ({ services: offered }) }),
    });
    selected.add(id);
  }
  selected.add("test.ports");
  for (const source of options.sources ?? []) {
    runtime.add(source);
    selected.add(source.manifest.id);
  }
  const events: import("@yomni/contracts").RunEvent[] = [];
  let client!: RunExecutionClient,
    workflow!: ConversationWorkflowClient,
    state!: RunStateClient,
    consumer!: PluginContext,
    resources!: WorkspaceResourceClient;
  const consumes: Record<
    string,
    { contract: string; apiVersion: number; autoBind: true }
  > = {};
  for (const [alias, contract] of Object.entries({
    query: "yomni.runs.query",
    scheduling: "yomni.runs.scheduling",
    continuations: "yomni.runs.continuations",
    commands: "yomni.runs.commands",
    control: "yomni.runs.control",
    management: "yomni.runs.management",
    observations: "yomni.runs.observations",
    workflowQuery: "yomni.conversations.workflow.query",
    workflowWrite: "yomni.conversations.workflow.write",
    workflowRuns: "yomni.conversations.workflow.runs",
    workflowQueue: "yomni.conversations.workflow.queue",
    runQuery: "yomni.runs.state.query",
    runWrite: "yomni.runs.state.write",
    journalQuery: "yomni.runs.journal.query",
    journalWrite: "yomni.runs.journal.write",
    resources: "yomni.workspaces.resources",
    toolsManagement: "yomni.agent-tools.management",
    toolsCatalog: "yomni.agent-tools.catalog",
  }))
    consumes[alias] = { contract, apiVersion: 1, autoBind: true };
  if (options.execute === false)
    for (const alias of ["commands", "continuations"])
      consumes[alias] = { ...consumes[alias]!, optional: true } as never;
  const defaultPermissions = [
    "yomni.runs.read",
    "yomni.runs.schedule",
    "yomni.runs.execute",
    "yomni.runs.manage",
    "yomni.runs.observe",
    "yomni.runs.interact",
    "yomni.conversation-workflow.read",
    "yomni.conversation-workflow.write",
    "yomni.run-state.read",
    "yomni.run-state.write",
    "yomni.workspace-resources.manage",
    "yomni.agent-tools.manage",
    "yomni.agent-tools.read",
  ];
  const runManifest = JSON.parse(
    await readFile(join(pluginRoot, "runs/yomni-manifest.json"), "utf8"),
  );
  const consumerPermissions = options.broadPermissions
    ? [
        ...(runManifest.permissions as string[]),
        "yomni.agent-tools.manage",
        "yomni.agent-tools.read",
      ]
    : defaultPermissions.filter(
        (id) => options.execute !== false || id !== "yomni.runs.execute",
      );
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.consumer",
      name: "Runs consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: consumerPermissions,
      ...(options.broadPermissions
        ? { optionalPermissions: runManifest.optionalPermissions }
        : {}),
      declarations: {},
      consumes,
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
        const h = host.services!;
        resources = new WorkspaceResourceClient(h.resources!);
        client = runExecutionClient({
          query: h.query!,
          commands: h.commands!,
          control: h.control!,
          management: h.management!,
          observations: h.observations!,
          scheduling: h.scheduling!,
        });
        const changes = client.events({ signal: host.lifetime.revokedSignal });
        const reading = (async () => {
          try {
            for await (const event of changes) events.push(event);
          } catch (error) {
            if (!host.lifetime.revokedSignal.aborted) throw error;
          }
        })();
        host.lifetime.defer(async () => {
          await changes.return?.();
          await reading;
        });
        workflow = conversationWorkflowClient({
          query: h.workflowQuery!,
          write: h.workflowWrite!,
          runs: h.workflowRuns!,
          queue: h.workflowQueue!,
        });
        state = runStateClient({
          query: h.runQuery!,
          write: h.runWrite!,
          journalQuery: h.journalQuery!,
          journalWrite: h.journalWrite!,
        });
      },
    }),
  });
  selected.add("test.consumer");
  if (options.projection) {
    runtime.add({
      manifest: parsePluginManifest({
        id: "test.projection",
        name: "Run projection",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: ["yomni.runs.read"],
        declarations: {},
        consumes: {
          query: { contract: "yomni.runs.query", apiVersion: 1, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          const events = runExecutionClient({
            query: host.services!.query!,
          }).events({ signal: host.lifetime.revokedSignal });
          let terminal!: () => void;
          const completed = new Promise<void>((resolve) => {
            terminal = resolve;
          });
          const reading = (async () => {
            try {
              for await (const event of events) {
                calls.push(`projection.${event.type}`);
                if (
                  ["run.completed", "run.cancelled", "run.failed"].includes(
                    event.type,
                  )
                )
                  terminal();
              }
            } catch {
              /* revoked after bounded delivery */
            }
          })();
          host.signal.addEventListener(
            "abort",
            () => {
              void host.lifetime.dispose();
            },
            { once: true },
          );
          host.lifetime.finalize(async () => {
            if (calls.includes("model")) await completed;
          });
          host.lifetime.defer(async () => {
            calls.push("projection.dispose");
            await events.return?.();
            await reading;
          });
        },
      }),
    });
    selected.add("test.projection");
  }
  await runtime.reconcile(selected);
  if (!options.noSupport) {
    const inactive = runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => `${entry.manifest.id}: ${entry.error ?? entry.state}`);
    if (inactive.length)
      throw new Error(
        `Run owner fixture failed to activate: ${inactive.join("; ")}`,
      );
  }
  return {
    close,
    root,
    runtime,
    selected,
    client,
    get scheduling() {
      return runSchedulingClient(consumer.services!.scheduling!);
    },
    workflow,
    state,
    consumer,
    selection,
    entered,
    calls,
    resources,
    get tools() {
      return new AgentToolsClient({
        catalog: consumer.services!.toolsCatalog!,
        management: consumer.services!.toolsManagement!,
      });
    },
    completionBudgets,
    events,
    consumerPermissions,
    toolResources: () => ({ opened, closed }),
  };
}
