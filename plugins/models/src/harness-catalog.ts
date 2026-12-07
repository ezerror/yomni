import { z } from "zod";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  AGENT_HARNESS_CONTRACT,
  AGENT_RUNTIME_CONTRACT,
} from "@yomni/contracts";
import type { AgentHarnessOption } from "@yomni/contracts/model-profiles";
import { effort, protocol } from "./schemas";

const descriptor = z
  .object({
    id: z.string().min(1).max(200),
    runtimeId: z.string().min(1).max(200).optional(),
    name: z.string().min(1).max(80),
    available: z.boolean().optional(),
    protocol: protocol.optional(),
    directReasoningEfforts: z.array(effort).optional(),
    subscriptionModelReasoningEfforts: z.record(z.string().min(1).max(200), z.array(effort)).optional(),
    directFastModels: z.array(z.string().min(1).max(200)).max(1000).optional(),
  })
  .strict();

export function harnessCatalogKey(host: PluginContext): string {
  return JSON.stringify(
    (host.catalog?.list() ?? [])
      .filter((entry) =>
        Object.values(entry.manifest.provides ?? {}).some(
          (offer) => offer.contract === AGENT_HARNESS_CONTRACT.contract,
        ),
      )
      .map((entry) => [
        entry.manifest.id,
        entry.generation,
        entry.enabled,
        entry.available,
        entry.demandable,
      ]),
  );
}

/** Discover enabled runtime plugins through public declarations, never a built-in ID list. */
export async function availableHarnesses(
  host: PluginContext,
): Promise<AgentHarnessOption[]> {
  if (!host.catalog || !host.selectService) return [];
  const options = await Promise.all(
    host.catalog.list().flatMap((entry) => {
      if (!entry.enabled || (!entry.available && !entry.demandable)) return [];
      return Object.entries(entry.manifest.provides ?? {}).flatMap(
        ([service, offer]) => {
          if (
            offer.contract !== AGENT_HARNESS_CONTRACT.contract ||
            offer.apiVersion !== 1 ||
            (offer.transport ?? "clone") !== "clone"
          )
            return [];
          return [
            (async () => {
              try {
                const handle = await host.selectService!("harnessMetadata", {
                  provider: entry.manifest.id,
                  service,
                });
                const value = descriptor.parse(
                  await handle.call("describe", {}),
                );
                const runtimeId = value.runtimeId ?? value.id;
                const runtime = entry.manifest.provides?.[runtimeId];
                if (
                  value.available === false ||
                  !runtimeId.startsWith(entry.manifest.id + ".") ||
                  runtime?.contract !== AGENT_RUNTIME_CONTRACT.contract ||
                  runtime.apiVersion !== 1 ||
                  runtime.transport !== "reference"
                )
                  return undefined;
                const option: AgentHarnessOption = {
                  id: value.id,
                  ...(value.runtimeId ? { runtimeId: value.runtimeId } : {}),
                  name: value.name,
                  provider: entry.manifest.id,
                  ...(value.protocol ? { protocol: value.protocol } : {}),
                  ...(value.directReasoningEfforts
                    ? { directReasoningEfforts: value.directReasoningEfforts }
                    : {}),
                  ...(value.directFastModels
                    ? { directFastModels: value.directFastModels }
                    : {}),
                  ...(value.subscriptionModelReasoningEfforts
                    ? { subscriptionModelReasoningEfforts: value.subscriptionModelReasoningEfforts }
                    : {}),
                };
                return option;
              } catch (error) {
                host.signal.throwIfAborted();
                console.warn(
                  "Harness metadata unavailable",
                  entry.manifest.id,
                  error,
                );
                return undefined;
              }
            })(),
          ];
        },
      );
    }),
  );
  return options.filter((option): option is AgentHarnessOption => !!option);
}
