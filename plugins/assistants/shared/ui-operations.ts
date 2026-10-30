export interface AssistantUiOperationReceipt {
  readonly kind: "operation";
  readonly id: string;
}

export type AssistantUiOperationResult<T = unknown> =
  | { readonly status: "pending" }
  | { readonly status: "succeeded"; readonly value?: T }
  | {
      readonly status: "failed";
      readonly code: "OPERATION_FAILED" | "OPERATION_UNAVAILABLE";
    }
  | { readonly status: "cancelled" };
