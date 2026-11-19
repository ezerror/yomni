export interface VendorModel {
  readonly id: string;
  readonly name: string;
  readonly api: string;
  readonly baseUrl: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly supportsImages?: boolean;
  readonly reasoningEfforts: readonly import("./model-profiles").ReasoningEffort[];
}
export const MODEL_ACCOUNTS_CONTRACT = {
  contract: "yomni.models.accounts",
  apiVersion: 1,
} as const;
export const MODEL_ACCOUNT_OPERATIONS_CONTRACT = {
  contract: "yomni.models.account-operations",
  apiVersion: 1,
} as const;
export const MODEL_ACCOUNT_LOGIN_CONTRACT = {
  contract: "yomni.models.account-login",
  apiVersion: 1,
} as const;
export interface VendorLoginStatus {
  readonly loginId: string;
  readonly vendorId: string;
  readonly accountId: string;
  readonly state: "pending" | "done" | "cancelled" | "error";
  readonly prompts: readonly Extract<
    VendorLoginEvent,
    { readonly type: "prompt" }
  >[];
  readonly lastEvent?: VendorLoginEvent;
}

export interface VendorAccount {
  readonly id: string;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly models: readonly VendorModel[];
  readonly selectedModelIds: readonly string[];
  readonly defaultHarness?: string;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly modelBudgets?: Readonly<
    Record<string, import("./model-profiles").ModelRuntimeBudget>
  >;
  readonly updatedAt: string;
}

/** Sparse account settings; record values replace the prior overrides. */
export interface VendorAccountSettings {
  readonly label?: string;
  readonly enabled?: boolean;
  readonly selectedModelIds?: readonly string[];
  readonly defaultHarness?: string | null;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly modelBudgets?: Readonly<
    Record<string, import("./model-profiles").ModelRuntimeBudget>
  >;
}

export interface VendorAccountProvider {
  readonly id: string;
  readonly name: string;
  readonly loginLabel: string;
  readonly accounts: readonly VendorAccount[];
}

export type VendorLoginEvent = {
  readonly loginId: string;
  readonly vendorId: string;
} & (
  | { readonly type: "info" | "progress"; readonly message: string }
  | {
      readonly type: "authUrl";
      readonly url: string;
      readonly opened: boolean;
      readonly instructions?: string;
    }
  | {
      readonly type: "deviceCode";
      readonly userCode: string;
      readonly verificationUri: string;
    }
  | {
      readonly type: "prompt";
      readonly promptId: string;
      readonly promptType: "text" | "secret" | "select" | "manual_code";
      readonly message: string;
      readonly options?: readonly { id: string; label: string }[];
    }
  | { readonly type: "promptCancelled"; readonly promptId: string }
  | { readonly type: "done"; readonly accountId: string }
  | { readonly type: "cancelled" }
  | { readonly type: "error"; readonly message: string }
);
