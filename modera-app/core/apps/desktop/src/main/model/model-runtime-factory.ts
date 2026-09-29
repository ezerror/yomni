import type {
  ModelAdapter,
  ModelProfile,
  ReasoningEffort,
  StartRunInput,
} from "@modera/contracts";
import { createModelAdapter } from "./create-model-adapter";
import { HostError } from "../infrastructure/host-error";

type ResolvedProfile = ModelProfile & { readonly apiKey: string };
export type ApiModelFactory = (
  profile: ResolvedProfile,
  input: StartRunInput,
) => ModelAdapter;

export interface AccountModelSource {
  adapter(
    accountId: string,
    modelId: string,
    reasoning: ReasoningEffort,
  ): Promise<ModelAdapter>;
}

/** Selects a model transport without mixing account lifecycle into profile storage. */
export class ModelRuntimeFactory {
  constructor(
    private readonly accounts: () => AccountModelSource | undefined,
    private readonly createApi: ApiModelFactory = createModelAdapter,
  ) {}

  create(profile: ResolvedProfile, input: StartRunInput): ModelAdapter {
    if (profile.connection?.kind === "agent")
      throw new HostError(
        "INVALID_STATE",
        "model-runtime",
        "外部 Agent 连接不能作为模型传输使用",
        false,
      );
    if (profile.connection?.kind !== "account")
      return this.createApi(profile, input);
    const accounts = this.accounts();
    const accountId = profile.connection.accountId;
    if (!accounts)
      throw new HostError(
        "CONNECTION_FAILED", "model-runtime", "厂商账户服务不可用", false,
      );
    return {
      async *stream(request) {
        request.signal.throwIfAborted();
        const adapter = await accounts.adapter(
          accountId,
          input.selection.model,
          input.selection.reasoningEffort,
        );
        request.signal.throwIfAborted();
        yield* adapter.stream(request);
      },
    };
  }
}
