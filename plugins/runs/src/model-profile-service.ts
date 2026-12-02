import { createHash } from "node:crypto";
import type {
  AgentRuntime,
  AgentRuntimeDependencies,
  ModelAdapter,
  ModelProfile,
  StartRunInput,
} from "./domain";
import type { ModelSelection, ResolvedModelSelection } from "@yomni/contracts/model-profiles";
import type {
  ServiceBinding,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import { MODEL_INFERENCE_CONTRACT } from "@yomni/contracts/model-inference";
import { modelInferenceAdapter } from "@yomni/plugin-sdk/model-inference";

/** Run-owned consumer of public profile/selection services; never owns configuration or credentials. */
export class ModelProfileService {
  constructor(
    private readonly handles: {
      profiles: ServiceHandle;
      selection: ServiceHandle;
      select(
        alias: string,
        binding: ServiceBinding,
        scope?: ServiceCallScope,
      ): Promise<ServiceHandle>;
      cliRuntime?: (
        profileId: string,
        input: StartRunInput,
        dependencies?: AgentRuntimeDependencies,
      ) => Promise<AgentRuntime>;
      authorizeExecution?: (profile: ModelProfile, harness?: string) => void;
    },
  ) {}
  authorizeExecution(profile: ModelProfile, harness?: string): void {
    this.handles.authorizeExecution?.(profile, harness);
  }
  get connections() {
    return {
      runtime: async (profileId: string, input: StartRunInput, dependencies?: AgentRuntimeDependencies) => {
        if (!this.handles.cliRuntime)
          throw new Error(
            "Enable a CLI model runtime provider before using this connection",
          );
        return this.handles.cliRuntime(profileId, input, dependencies);
      },
    };
  }
  resolve(id: string): Promise<ModelProfile> {
    return this.handles.profiles.call("resolve", {
      id,
    }) as Promise<ModelProfile>;
  }
  async resolveSelection(selection: ModelSelection): Promise<ModelProfile> {
    const resolved = (await this.handles.selection.call(
      "resolve",
      selection,
    )) as ResolvedModelSelection;
    return resolved.profile;
  }
  list(): Promise<readonly ModelProfile[]> {
    return this.handles.profiles.call("list", {}) as Promise<
      readonly ModelProfile[]
    >;
  }
  supportsImages(profile: ModelProfile, model: string): Promise<boolean> {
    return this.handles.profiles.call("supportsImages", {
      id: profile.id,
      model,
    }) as Promise<boolean>;
  }
  createAdapter(_profile: ModelProfile, input: StartRunInput): ModelAdapter {
    const handles = this.handles;
    return {
      async *stream(request) {
        request.signal.throwIfAborted();
        const scope = {
          signal: request.signal,
          ...(request.projectId ? { projectId: request.projectId } : {}),
          sessionId: request.sessionId,
        };
        const selected = (await handles.selection.call(
          "resolve",
          input.selection,
          scope,
        )) as ResolvedModelSelection;
        const provider = selected.provider;
        if (
          (provider.kind !== "api" && provider.kind !== "account") ||
          !provider.service.id.startsWith(`${provider.owner}.`) ||
          provider.service.contract !== MODEL_INFERENCE_CONTRACT.contract ||
          provider.service.apiVersion !== MODEL_INFERENCE_CONTRACT.apiVersion ||
          (provider.service.transport ?? "clone") !== "clone"
        )
          throw new Error(
            "The selected provider does not offer model inference",
          );
        const handle = await handles.select(
          "modelInference",
          { provider: provider.owner, service: provider.service.id },
          scope,
        );
        request.signal.throwIfAborted();
        yield* modelInferenceAdapter(handle, selected.selection, {
          requestId: createHash("sha256").update(input.sessionId).digest("hex"),
        }).stream(request);
      },
    };
  }
}
