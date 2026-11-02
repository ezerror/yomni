import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import type { PluginContext, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  AgentRuntime,
  ModelAdapter,
  ModelRequest,
} from "@anypal/contracts/agent";
import type { StartRunInput } from "@anypal/contracts";
import {
  MODEL_PROFILES_CONTRACT,
  MODEL_OPERATIONS_CONTRACT,
  MODEL_CATALOG_CONTRACT,
  MODEL_SELECTION_CONTRACT,
  type ModelCatalogSnapshot,
  type ModelProfile,
  type ModelSelection,
} from "@anypal/contracts/model-profiles";
import {
  MODEL_ENDPOINT_CONTRACT,
  MODEL_ENDPOINT_SELECTION_CONTRACT,
} from "@anypal/contracts/model-endpoint";
import { MODEL_INFERENCE_CONTRACT } from "@anypal/contracts/model-inference";
import {
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
} from "@anypal/contracts/model-cli";
import {
  ModelProfilesClient,
  type ModelProfilesClientPorts,
} from "@anypal/plugin-sdk/model-profiles";
import { ModelCliClient, modelCliRuntime } from "@anypal/plugin-sdk/model-cli";
import { modelInferenceAdapter } from "@anypal/plugin-sdk/model-inference";
import { builtSource } from "./run-owner";

type RuntimeInput = Pick<StartRunInput, "selection" | "executionMode">;
export type FixtureModelClient = ModelProfilesClient & {
  resolve(id: string): Promise<ModelProfile>;
  createAdapter(profile: ModelProfile, input: RuntimeInput): ModelAdapter;
  connections: {
    runtime(id: string, input: RuntimeInput): Promise<AgentRuntime>;
  };
};
const MODEL_CONSUMER = "test.model-consumer";
const CLI_CONSUMER = "test.model-cli-consumer";
const dynamic = (offer: {
  readonly contract: string;
  readonly apiVersion: number;
}) => ({
  ...offer,
  transport: "clone" as const,
  autoBind: true,
  optional: true,
  bindingMode: "dynamic" as const,
});
const requestScope = (request: ModelRequest): ServiceCallScope => ({
  signal: request.signal,
  ...(request.projectId ? { projectId: request.projectId } : {}),
  ...(request.sessionId ? { sessionId: request.sessionId } : {}),
});

/** Actual built owners, public Kernel and ordinary declared SDK consumers; no desktop services or owner constructors. */
export async function modelOwnerFixture(
  root: string,
  catalog?: { list(): Promise<ModelCatalogSnapshot> },
) {
  await mkdir(root, { recursive: true });
  if (catalog) {
    const snapshot = await catalog.list();
    await writeFile(
      join(root, "catalog.json"),
      JSON.stringify({
        ...snapshot,
        source: "https://models.dev/experimental/v2.0/api.json",
        updatedAt: new Date().toISOString(),
        models: snapshot.models.map((model) => ({
          reasoning: false,
          supportsReasoningToggle: false,
          reasoningEfforts: [],
          ...model,
        })),
      }),
    );
  }
  const enabled = new Set([
    "test.secure-storage",
    "pal.models",
    "pal.model-api",
    MODEL_CONSUMER,
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => (id === "pal.models" ? root : join(root, id)),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.secure-storage",
      name: "Test secure storage",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["pal.storage.read", "pal.storage.write"],
      provides: {
        "test.secure-storage.codec": {
          contract: "pal.platform.secure-storage",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "test.secure-storage.codec": {
            contract: "pal.platform.secure-storage",
            apiVersion: 1,
            methods: {
              status: {
                requiredPermissions: ["pal.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["pal.storage.write"],
                call: async (raw) => ({
                  ciphertext: Buffer.from(
                    (raw as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["pal.storage.read"],
                call: async (raw) => ({
                  value: Buffer.from(
                    (raw as { ciphertext: string }).ciphertext,
                    "base64",
                  ).toString(),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add(await builtSource("models"));
  runtime.add(await builtSource("model-api"));
  let consumer!: PluginContext;
  let cliConsumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: MODEL_CONSUMER,
      name: "Test model consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [
        "pal.models.read",
        "pal.models.write",
        "pal.models.use",
        "pal.models.generate",
        "pal.process.spawn",
      ],
      consumes: {
        profiles: { ...MODEL_PROFILES_CONTRACT, autoBind: true },
        operations: { ...MODEL_OPERATIONS_CONTRACT, autoBind: true },
        catalog: { ...MODEL_CATALOG_CONTRACT, autoBind: true },
        selection: { ...MODEL_SELECTION_CONTRACT, autoBind: true },
        endpoints: { ...MODEL_ENDPOINT_SELECTION_CONTRACT, autoBind: true },
        modelEndpoints: dynamic(MODEL_ENDPOINT_CONTRACT),
        modelInference: dynamic(MODEL_INFERENCE_CONTRACT),
        modelCli: dynamic(MODEL_CLI_RUNTIME_CONTRACT),
      },
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
      },
    }),
  });
  const service = (context: PluginContext, alias: string) => {
    const handle = context.services?.[alias];
    if (!handle) throw new Error(`Enable the model provider for ${alias}`);
    return handle;
  };
  const ports: ModelProfilesClientPorts = {
    get profiles() {
      return service(consumer, "profiles");
    },
    get operations() {
      return service(consumer, "operations");
    },
    get catalog() {
      return service(consumer, "catalog");
    },
    get selection() {
      return service(consumer, "selection");
    },
    get endpoints() {
      return service(consumer, "endpoints");
    },
    endpointAlias: "modelEndpoints",
    selectService: async (alias, binding, scope) => {
      if (!consumer.selectService)
        throw new Error("Model service selection is unavailable");
      return consumer.selectService(alias, binding, scope);
    },
  };
  const profiles = new ModelProfilesClient(ports);
  const nativeRuntime = async (
    selection: ModelSelection,
    scope?: ServiceCallScope,
    executionMode?: StartRunInput["executionMode"],
  ): Promise<AgentRuntime> => {
    const resolved = await profiles.resolveSelection(selection, scope);
    if (resolved.provider.kind !== "cli")
      throw new Error("Choose a CLI provider");
    const handle = await ports.selectService!(
      "modelCli",
      {
        provider: resolved.provider.owner,
        service: resolved.provider.service.id,
      },
      scope,
    );
    return modelCliRuntime(handle, resolved.profile.id, {
      selection: resolved.selection,
      ...(executionMode ? { executionMode } : {}),
    });
  };
  const client: FixtureModelClient = Object.assign(profiles, {
    resolve: (id: string) => profiles.resolveProfile(id),
    createAdapter: (
      _profile: ModelProfile,
      input: RuntimeInput,
    ): ModelAdapter => ({
      async *stream(request) {
        const scope = requestScope(request);
        const selected = await profiles.resolveSelection(
          input.selection,
          scope,
        );
        const handle = await ports.selectService!(
          "modelInference",
          {
            provider: selected.provider.owner,
            service: selected.provider.service.id,
          },
          scope,
        );
        yield* modelInferenceAdapter(handle, selected.selection).stream(
          request,
        );
      },
    }),
    connections: {
      runtime: async (
        _id: string,
        input: RuntimeInput,
      ): Promise<AgentRuntime> => ({
        async *run(request) {
          yield* (
            await nativeRuntime(
              input.selection,
              requestScope(request),
              input.executionMode,
            )
          ).run(request);
        },
      }),
    },
  });
  const reconcile = async () => {
    await runtime.reconcile(enabled);
    const failed = runtime
      .list()
      .filter(
        (entry) => enabled.has(entry.manifest.id) && entry.state !== "active",
      );
    if (failed.length)
      throw new Error(
        JSON.stringify(
          failed.map((entry) => ({
            id: entry.manifest.id,
            error: entry.error,
          })),
        ),
      );
  };
  await reconcile();
  const enableCli = async () => {
    runtime.add(await builtSource("model-cli"));
    runtime.add({
      manifest: parsePluginManifest({
        id: CLI_CONSUMER,
        name: "Test CLI consumer",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: [
          "pal.model-cli.read",
          "pal.model-cli.write",
          "pal.models.generate",
          "pal.process.spawn",
        ],
        consumes: {
          catalog: { ...MODEL_CLI_CATALOG_CONTRACT, autoBind: true },
          operations: { ...MODEL_CLI_OPERATIONS_CONTRACT, autoBind: true },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          cliConsumer = host;
        },
      }),
    });
    enabled.add("pal.model-cli");
    enabled.add(CLI_CONSUMER);
    await reconcile();
    return new ModelCliClient({
      get catalog() {
        return service(cliConsumer, "catalog");
      },
      get operations() {
        return service(cliConsumer, "operations");
      },
    });
  };
  return {
    client,
    ports,
    runtime,
    enabled,
    enableCli,
    nativeRuntime,
    close: () => runtime.close(),
  };
}
