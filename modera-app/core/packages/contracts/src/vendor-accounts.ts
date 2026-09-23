export interface VendorModel {
  readonly id: string;
  readonly name: string;
  readonly api: string;
  readonly baseUrl: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly reasoningEfforts: readonly import("./models").ReasoningEffort[];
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
  readonly updatedAt: string;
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
