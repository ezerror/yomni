import {
  AGENT_HARNESS_CONTRACT,
  AGENT_RUNTIME_CONTRACT,
  type AgentRunInvocation,
} from "@yomni/contracts";
import {
  MODEL_WORKER_TRANSPORT_CONTRACT,
  type ModelWorkerTransportLease,
} from "@yomni/contracts/model-background-transport";
import type { ResolvedModelSelection } from "@yomni/contracts/model-profiles";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { ModelCliOwner } from "./owner";
import { HandoffFiles } from "./protocols/handoff-files";
import { join } from "node:path";

export const apiHarnessProtocols = {
  claude: "anthropic-messages",
  codex: "openai-responses",
} as const;
export type ApiHarnessId = keyof typeof apiHarnessProtocols;
export const apiHarnessRuntimeId = (provider: string, adapter: ApiHarnessId) =>
  `${provider}.${adapter}-runtime`;
export const directReasoningEfforts = {
  claude: ["default", "none", "low", "medium", "high", "xhigh", "max"],
  codex: ["default", "none", "minimal", "low", "medium", "high", "xhigh"],
} as const satisfies Record<
  ApiHarnessId,
  readonly ResolvedModelSelection["selection"]["reasoningEffort"][]
>;

/** The native process receives only this run's loopback credential. */
export type ApiCliRoute = Pick<
  ModelWorkerTransportLease,
  "baseUrl" | "apiKey" | "model" | "nativeTools"
> & {
  home: string;
  compatibility?: boolean;
  subscription?: boolean;
  history?: HandoffFiles;
};

export function apiHarnessServices(host: PluginContext, owner: ModelCliOwner) {
  const services: Record<string, PluginService> = {};
  for (const adapter of ["claude", "codex"] as const) {
    const id = apiHarnessRuntimeId(host.pluginId, adapter);
    services[`${host.pluginId}.${adapter}-harness`] = {
      ...AGENT_HARNESS_CONTRACT,
      methods: {
        describe: {
          call: async () => {
            const executable = await owner.harnessExecutable(adapter, "display");
            const models = executable
              ? await owner.harnessModels(adapter, executable)
              : undefined;
            const fastModels = models
              ?.filter((model) => model.supportsFastMode)
              .map((model) => model.id);
            return {
              id,
              name: adapter === "claude" ? "Claude Code" : "Codex",
              protocol: apiHarnessProtocols[adapter],
              directReasoningEfforts: directReasoningEfforts[adapter],
              ...(models?.length
                ? {
                    subscriptionModelReasoningEfforts: Object.fromEntries(
                      models.map(({ id, reasoningEfforts }) => [
                        id,
                        reasoningEfforts.length ? reasoningEfforts : ["default"],
                      ]),
                    ),
                  }
                : {}),
              ...(fastModels?.length ? { directFastModels: fastModels } : {}),
              available: Boolean(executable),
            };
          },
        },
      },
    };
    services[id] = {
      ...AGENT_RUNTIME_CONTRACT,
      methods: {
        run: {
          timeoutMs: 0,
          requiredPermissions: ["yomni.models.generate", "yomni.process.spawn"],
          call: async () => {
            throw new Error("Use the native CLI event stream");
          },
          async *stream(raw, context) {
            const { dependencies, request } = raw as AgentRunInvocation;
            const api = dependencies.apiConnection;
            if (!api || api.selection.harness !== id)
              throw new Error(
                "Choose a model connection and a native harness for this run",
              );
            if (
              !dependencies.externalToolsAllowed ||
              !dependencies.nativeProcessAllowed
            )
              throw new Error("This run does not permit native CLI tools");
            if (
              request.sessionId !== context.sessionId ||
              request.projectId !== context.projectId
            )
              throw new Error("CLI request does not match its calling scope");
            const executable = await owner.harnessExecutable(adapter);
            if (!executable)
              throw new Error(
                "Install the selected CLI or configure its executable",
              );
            const signal = AbortSignal.any([
              host.signal,
              context.signal,
              request.signal,
            ]);
            const scope = { ...context, signal };
            const { lease, endpointIdentity, compatibility, subscription } =
              await leaseApiModel(host, api.selection, adapter, scope);
            const history = new HandoffFiles(
              join(host.storagePath, "handoffs"),
              dependencies.executor,
              dependencies.context?.inputBudget ?? 48000,
            );
            try {
              yield* owner.runSelected(
                {
                  profileId: api.selection.profileId,
                  selection: api.selection,
                  executionMode: api.executionMode,
                  request,
                },
                { ...scope, signal: AbortSignal.any([signal, lease.signal]) },
                {
                  adapter,
                  executable,
                  lease,
                  endpointIdentity,
                  compatibility,
                  subscription,
                  history,
                },
                dependencies.executor
                  ? {
                      executor: dependencies.executor,
                      maxResultTokens: dependencies.context?.maxToolResultTokens,
                    }
                  : undefined,
              );
            } finally {
              try {
                await history.close();
              } finally {
                await lease.release();
              }
            }
          },
        },
      },
    };
  }
  return services;
}

export async function leaseApiModel(
  host: PluginContext,
  selection: ResolvedModelSelection["selection"],
  adapter: ApiHarnessId,
  context: ServiceCallContext,
  lifetime = context.signal,
) {
  const scope = {
    signal: context.signal,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  };
  const selected = (await host.services?.selection?.call(
    "resolve",
    selection,
    scope,
  )) as ResolvedModelSelection | undefined;
  const provider = selected?.provider;
  const offer = provider?.workerTransport;
  if (
    !selected ||
    (provider?.kind !== "api" && provider?.kind !== "account") ||
    !offer ||
    !host.selectService ||
    offer.contract !== MODEL_WORKER_TRANSPORT_CONTRACT.contract ||
    offer.apiVersion !== MODEL_WORKER_TRANSPORT_CONTRACT.apiVersion ||
    offer.transport !== "reference" ||
    !offer.id.startsWith(provider.owner + ".")
  )
    throw new Error(
      "The selected model connection does not offer a native model endpoint",
    );
  const transport = await host.selectService(
    "workerTransport",
    {
      provider: provider.owner,
      service: offer.id,
    },
    scope,
  );
  const protocol = apiHarnessProtocols[adapter];
  const subscription = provider.kind === "account";
  const accountRoute =
    selected.profile.workerRoutes?.[selection.model]?.[protocol];
  if (subscription && !accountRoute)
    throw new Error(
      "The selected subscription model does not support this engine",
    );
  const endpoint =
    selected.profile.protocol !== protocol
      ? selected.profile.modelConfigurations?.[selection.model]
          ?.protocolEndpoints?.[protocol]
      : undefined;
  const direct = subscription
    ? accountRoute === "direct"
    : selected.profile.protocol === protocol || Boolean(endpoint);
  const harness = selected.profile.harnesses?.find(
    (item) => item.id === apiHarnessRuntimeId(host.pluginId, adapter),
  );
  const byModel = subscription ? harness?.subscriptionModelReasoningEfforts : undefined;
  const efforts: readonly string[] =
    byModel && Object.hasOwn(byModel, selection.model)
      ? byModel[selection.model] ?? directReasoningEfforts[adapter]
      : directReasoningEfforts[adapter];
  if (direct && !efforts.includes(selection.reasoningEffort))
    throw new Error(
      "Choose a reasoning level supported by this native API route",
    );
  const lease = (await transport.call(
    "lease",
    {
      profileId: selection.profileId,
      model: selection.model,
      // The subscription passthrough forwards the effort from Codex's own request.
      ...(!subscription || !direct
        ? { reasoningEffort: selection.reasoningEffort }
        : {}),
      ...(subscription && selection.fastMode !== undefined
        ? { fastMode: selection.fastMode }
        : {}),
      lifetime,
      protocol: apiHarnessProtocols[adapter],
    },
    scope,
  )) as ModelWorkerTransportLease;
  return {
    lease,
    compatibility: !direct,
    subscription,
    endpointIdentity: JSON.stringify([
      provider.owner,
      subscription
        ? selected.profile.id
        : (endpoint?.baseUrl ?? selected.profile.baseUrl),
      subscription
        ? accountRoute
        : endpoint
          ? protocol
          : selected.profile.protocol,
    ]),
  };
}
