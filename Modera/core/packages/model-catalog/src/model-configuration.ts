import type { ModelProfile, ReasoningEffort } from "@modera/contracts";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

export function modelLabel(
  profile: ModelProfile | undefined,
  model: string,
): string {
  const config = profile?.modelConfigurations;
  return config && Object.hasOwn(config, model)
    ? config[model]?.alias || model
    : model;
}

export function modelEfforts(
  profile: ModelProfile | undefined,
  model: string,
): readonly ReasoningEffort[] {
  const config = profile?.modelConfigurations;
  return config && Object.hasOwn(config, model)
    ? (config[model]?.reasoningEfforts ?? REASONING_EFFORTS)
    : REASONING_EFFORTS;
}

export function modelDefaultEffort(
  profile: ModelProfile,
  model: string,
): ReasoningEffort {
  const config = profile.modelConfigurations;
  const requested =
    config && Object.hasOwn(config, model)
      ? config[model]?.defaultReasoningEffort
      : undefined;
  const allowed = modelEfforts(profile, model);
  return requested && allowed.includes(requested)
    ? requested
    : (allowed[0] ?? "none");
}

/** Headers here are public configuration, never an alternate credential store. */
export function validateModelHeaders(
  headers: Readonly<Record<string, string>> = {},
): void {
  if (Object.keys(headers).length > 32)
    throw new Error("Too many custom headers");
  for (const [name, value] of Object.entries(headers)) {
    if (
      !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) ||
      /^(authorization|proxy-authorization|cookie|set-cookie|host|content-length|content-type|connection|transfer-encoding|x-api-key|api-key)$/i.test(
        name,
      ) ||
      /[\r\n]/.test(value) ||
      value.length > 2000
    )
      throw new Error(`Invalid or reserved header: ${name}`);
  }
}
