import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  STORAGE_PROVIDER_CONTRACT,
  type StorageArea,
} from "@yomni/contracts/storage-usage";
import { z } from "zod";

const target = z.object({ id: z.string().min(1).max(2000) }).strict();
/** Discover public offers. Routing tokens are opaque to the UI, never filesystem paths. */
export class StorageManagement {
  constructor(private readonly host: PluginContext) {}
  private providers() {
    return this.host
      .catalog!.list()
      .filter((entry) => entry.enabled && (entry.available || entry.demandable))
      .flatMap((entry) =>
        Object.entries(entry.manifest.provides ?? {}).flatMap(
          ([service, offer]) =>
            offer.contract === STORAGE_PROVIDER_CONTRACT.contract &&
            offer.apiVersion === 1 &&
            (offer.transport ?? "clone") === "clone"
              ? [{ provider: entry.manifest.id, service }]
              : [],
        ),
      );
  }
  private async handle(
    provider: { provider: string; service: string },
    context: ServiceCallContext,
  ) {
    return this.host.selectService!("storageProviders", provider, {});
  }
  async areas(context: ServiceCallContext): Promise<StorageArea[]> {
    const result: StorageArea[] = [];
    for (const provider of this.providers()) {
      const handle = await this.handle(provider, context);
      const areas = (await handle.call(
        "list",
        {},
        { signal: context.signal, timeoutMs: 120000 },
      )) as StorageArea[];
      result.push(
        ...areas.map((area) => ({
          ...area,
          id: JSON.stringify([provider.provider, provider.service, area.id]),
        })),
      );
    }
    return result;
  }
  async action(
    operation: "open" | "clear" | "configure",
    input: unknown,
    context: ServiceCallContext,
  ) {
    const value =
      operation === "configure"
        ? z
            .object({
              id: z.string().min(1).max(2000),
              reset: z.boolean().optional(),
            })
            .strict()
            .parse(input)
        : target.parse(input);
    const [owner, service, id] = z
      .tuple([z.string(), z.string(), z.string()])
      .parse(JSON.parse(value.id));
    const provider = this.providers().find(
      (item) => item.provider === owner && item.service === service,
    );
    if (!provider)
      throw new Error("Storage provider unavailable; refresh and retry");
    const handle = await this.handle(provider, context);
    const areas = (await handle.call(
      "list",
      {},
      { signal: context.signal, timeoutMs: 120000 },
    )) as StorageArea[];
    const area = areas.find((item) => item.id === id);
    if (!area)
      throw new Error("Storage location unavailable; refresh and retry");
    if (operation === "open")
      return this.host.services!.nativeLocations!.call(
        "open",
        { path: area.path },
        { signal: context.signal },
      );
    if (operation === "clear") {
      if (!area.clearable) throw new Error("This storage cannot be cleared");
      return handle.call(
        "clear",
        { id },
        { signal: context.signal, timeoutMs: 120000 },
      );
    }
    if (!area.configurable) throw new Error("This location cannot be changed");
    const path =
      "reset" in value && value.reset
        ? null
        : await this.host.services!.nativeLocations!.call(
            "choose",
            { path: area.path },
            { signal: context.signal },
          );
    if (path === undefined) return { cancelled: true };
    return handle.call(
      "configure",
      { id, path },
      { signal: context.signal, timeoutMs: 120000 },
    );
  }
}
