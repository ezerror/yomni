import type { ModelProtocol, ReasoningEffort } from "./model-profiles";

/** Catalog facts are separate from account availability and user overrides. */
export interface CatalogModel {
  readonly providerId: string;
  readonly providerName: string;
  readonly baseUrl?: string;
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly input: readonly string[];
  readonly output: readonly string[];
  readonly reasoning?: boolean;
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  readonly defaultReasoningEffort?: ReasoningEffort;
  readonly supportsReasoningToggle?: boolean;
  readonly tools?: boolean;
}

export interface ModelCatalogSnapshot {
  readonly source: string;
  readonly updatedAt: string;
  readonly models: readonly CatalogModel[];
}

/** Sparse overrides; absence follows catalog/adapter defaults. */
export interface ModelConfiguration {
  /** Additional native endpoints on this API connection for the same logical model. */
  readonly protocolEndpoints?: Partial<
    Record<ModelProtocol, { readonly baseUrl: string; readonly model?: string }>
  >;
  readonly disabledCompatibilityHarnesses?: readonly string[];
  /** Undefined follows the exact provider/model catalog entry. */
  readonly supportsImages?: boolean;
  readonly cliImages?: boolean;
  readonly cliFiles?: boolean;
  readonly supportsFastMode?: boolean;
  readonly cliReasoningOptions?: readonly import("./model-profiles").CliReasoningOption[];
  readonly alias?: string;
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  readonly defaultReasoningEffort?: ReasoningEffort;
}

/** Runtime and authentication are independent extension points. */
export type ModelConnection =
  | { readonly kind: "api"; readonly protocol: ModelProtocol }
  | { readonly kind: "account"; readonly accountId: string }
  | {
      readonly kind: "agent";
      readonly adapterId: string;
      readonly adapterName?: string;
      readonly instanceId: string;
    };

export type ModelAuthentication =
  | { readonly kind: "none" }
  | { readonly kind: "api-key"; readonly credentialId: string }
  | { readonly kind: "account"; readonly accountId: string }
  | { readonly kind: "external"; readonly adapterId: string };

export interface ModelAccount {
  readonly id: string;
  readonly adapterId: string;
  readonly label: string;
  readonly state: "connected" | "sign-in-required";
}

export interface ModelConnectionAdapter {
  readonly id: string;
  readonly kind: ModelConnection["kind"];
  readonly supports: {
    readonly discovery: boolean;
    readonly accounts: boolean;
    readonly resume: boolean;
    readonly approvals: boolean;
  };
}

export interface ModelTestResult {
  readonly model: string;
  readonly checkedAt: string;
  readonly elapsedMs: number;
}
