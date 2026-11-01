import type {
  ModelProfile,
  ModelRuntimeBudget,
} from "@anypal/contracts/model-profiles";
import { modelBudgetPreset } from "./budget-presets";

export function validateModelBudget(budget: ModelRuntimeBudget): void {
  for (const [value, minimum] of [
    [budget.contextInputBudget, 16000],
    [budget.maxOutputTokens, 1],
    [budget.contextWindowTokens, 16000],
  ] as const) {
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || value < minimum || value > 2000000)
    )
      throw new Error("Invalid model runtime budget");
  }
  if (budget.contextWindowTokens !== undefined) {
    if (budget.maxOutputTokens === undefined)
      throw new Error(
        "设置模型窗口时必须同时设置最大输出 token / Set an output limit with the context window",
      );
    if (
      availableInput(budget.contextWindowTokens, budget.maxOutputTokens) < 10000
    )
      throw new Error(
        "模型窗口扣除输出及余量后至少需要 10000 输入预算 / Leave at least 10000 input units after output and margin",
      );
  }
}

function availableInput(window: number, output: number): number {
  // Input budgets use portable token estimates, not UTF-8 byte counts.
  // Reserve protocol overhead; this is not a provider-specific tokenizer guarantee.
  return window - output - Math.max(1024, Math.ceil(window * 0.05));
}

export function resolveModelBudget(
  profile: Pick<ModelProfile, "modelBudgets" | "contextInputBudget"> & {
    baseUrl?: string;
  },
  model: string,
) {
  const explicit =
    profile.modelBudgets && Object.hasOwn(profile.modelBudgets, model)
      ? profile.modelBudgets[model]!
      : {};
  const override = {
    ...modelBudgetPreset(profile.baseUrl ?? "", model),
    ...explicit,
  };
  validateModelBudget(override);
  let inputBudget =
    override.contextInputBudget ??
    (override.contextWindowTokens !== undefined
      ? availableInput(override.contextWindowTokens, override.maxOutputTokens!)
      : (profile.contextInputBudget ?? 48000));
  if (override.contextWindowTokens !== undefined)
    inputBudget = Math.min(
      inputBudget,
      availableInput(override.contextWindowTokens, override.maxOutputTokens!),
    );
  return {
    inputBudget,
    ...(override.contextWindowTokens === undefined
      ? {}
      : {
          maxToolResultTokens: Math.floor(override.contextWindowTokens * 0.3),
        }),
    summaryInputBudget: Math.min(24000, inputBudget),
    ...(override.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: override.maxOutputTokens }),
  };
}
