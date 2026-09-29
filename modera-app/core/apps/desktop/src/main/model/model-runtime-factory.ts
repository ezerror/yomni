import type {
  ModelAdapter,
  ModelProfile,
  ReasoningEffort,
  StartRunInput,
} from "@modera/contracts";
import { createModelAdapter } from "./create-model-adapter";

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
    if (profile.connection?.kind !== "account")
      return this.createApi(profile, input);
    const accounts = this.accounts();
    const accountId = profile.connection.accountId;
    if (!accounts) throw new Error("厂商账户服务不可用");
    return {
      async *stream(request) {
        const adapter = await accounts.adapter(
          accountId,
          input.selection.model,
          input.selection.reasoningEffort,
        );
        yield* adapter.stream(request);
      },
    };
  }
}
