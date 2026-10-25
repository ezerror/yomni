import type {
  ModelAdapter,
  ModelProfile,
  ReasoningEffort,
  StartRunInput,
} from "@anypal/contracts";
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
    switch (profile.connection?.kind) {
      case undefined:
      case "api":
        return this.createApi(profile, input);
      case "agent":
        throw new HostError(
          "INVALID_STATE",
          "model-runtime",
          "外部 Agent 连接不能作为模型传输使用",
          false,
        );
      case "account":
        return this.createAccount(profile.connection.accountId, input);
      default: {
        const unhandled: never = profile.connection;
        void unhandled;
        throw new HostError(
          "INVALID_STATE",
          "model-runtime",
          "不支持的模型连接",
          false,
        );
      }
    }
  }

  private createAccount(accountId: string, input: StartRunInput): ModelAdapter {
    const accounts = this.accounts();
    if (!accounts)
      throw new HostError(
        "CONNECTION_FAILED",
        "model-runtime",
        "厂商账户服务不可用",
        false,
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
