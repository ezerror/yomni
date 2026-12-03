import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import {
  MODEL_PROFILES_CONTRACT,
  MODEL_OPERATIONS_CONTRACT,
  MODEL_CATALOG_CONTRACT,
  MODEL_SELECTION_CONTRACT,
  MODEL_PROVIDERS_CONTRACT,
  MODEL_CREDENTIALS_CONTRACT,
  type ModelProviderPublication,
  type ModelSelection,
  type SaveModelProfileInput,
  type ModelConversationRequest,
} from "@yomni/contracts/model-profiles";
import manifest from "../yomni-manifest.json";
import { ModelProfileRepository, type SecretCodec } from "./profile-repository";
import { ModelCatalog } from "./catalog";
import { ModelsOwner } from "./owner";
import { availableHarnesses, harnessCatalogKey } from "./harness-catalog";
import * as schema from "./schemas";
import {
  MODEL_ENDPOINT_SELECTION_CONTRACT,
  type ModelEndpointSelection,
} from "@yomni/contracts/model-endpoint";

const READ = "yomni.models.read";
const WRITE = "yomni.models.write";
const USE = "yomni.models.use";
const PUBLISH = "yomni.models.providers.publish";
const CREDENTIALS = "yomni.models.credentials.read";
function secrets(service: () => ServiceHandle | undefined): SecretCodec {
  const call = async (method: string, input: unknown): Promise<unknown> => {
    const handle = service();
    if (!handle)
      throw new Error(
        "OS secure storage is unavailable; enable a secure-storage provider",
      );
    return handle.call(method, input);
  };
  return {
    async encrypt(value) {
      const status = z
        .object({ available: z.boolean() })
        .strict()
        .parse(await call("status", {}));
      if (!status.available)
        throw new Error(
          "OS secure storage is unavailable; configure the system credential store",
        );
      return z
        .object({ ciphertext: z.string().min(1) })
        .strict()
        .parse(await call("encrypt", { value })).ciphertext;
    },
    async decrypt(ciphertext) {
      return z
        .object({ value: z.string() })
        .strict()
        .parse(await call("decrypt", { ciphertext })).value;
    },
  };
}

/** This activation constructs, persists and closes its own model data. */
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new ModelsOwner(
    new ModelProfileRepository(
      join(host.storagePath, "profiles.json"),
      secrets(() => host.services?.secureStorage),
    ),
    new ModelCatalog(
      join(host.storagePath, "catalog.json"),
      host.signal,
      host.resourcePath && join(host.resourcePath, "resources/catalog.json"),
    ),
    join(host.storagePath, "selection.json"),
    () => availableHarnesses(host),
  );
  const calls = new Set<Promise<unknown>>();
  let closed = false;
  const flush = async () => {
    await Promise.allSettled([...calls]);
    await owner.flush();
  };
  host.lifetime.finalize(flush);
  if (host.catalog) {
    let directoryKey = harnessCatalogKey(host);
    let cliDiscovery: AbortController | undefined;
    const observeCliDiscovery = () => {
      const handle = host.services?.connections;
      if (!handle || cliDiscovery) return;
      const controller = new AbortController();
      cliDiscovery = controller;
      void (async () => {
        try {
          const signal = AbortSignal.any([host.signal, controller.signal]);
          for await (const _change of handle.subscribe("discoveryChanged", { signal }))
            owner.changed();
        } catch (error) {
          if (!host.signal.aborted && !controller.signal.aborted)
            console.warn("CLI discovery subscription ended", error);
        } finally {
          if (cliDiscovery === controller) cliDiscovery = undefined;
        }
      })();
    };
    observeCliDiscovery();
    void (async () => {
      try {
        for await (const _revision of host.catalog!.changes(host.signal)) {
          const next = harnessCatalogKey(host);
          if (next !== directoryKey) {
            directoryKey = next;
            owner.changed();
            cliDiscovery?.abort();
            cliDiscovery = undefined;
          }
          observeCliDiscovery();
        }
      } catch (error) {
        if (!host.signal.aborted)
          console.warn("Harness catalog subscription failed", error);
      }
    })();
  }
  host.lifetime.defer(async () => {
    closed = true;
    await flush();
    await owner.close();
  });
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, context) {
      context.signal.throwIfAborted();
      if (closed) throw new Error("Model owner is closed");
      const pending = Promise.resolve().then(() => call(input, context));
      calls.add(pending);
      try {
        return await pending;
      } finally {
        calls.delete(pending);
      }
    },
  });
  const changed = {
    requiredPermissions: [READ],
    subscribe: (emit: (value: unknown) => void) => owner.onChanged(emit),
  };
  // Read the owner store now, so corrupt profile data fails activation visibly.
  await owner.profiles.list();
  host.signal.throwIfAborted();
  return {
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.models.profiles": {
        ...MODEL_PROFILES_CONTRACT,
        methods: {
          conversationOptions: method(READ, async (input) => {
            schema.empty.parse(input);
            return owner.conversationOptions();
          }),
          inspectConversationRequest: method(READ, async (input) =>
            owner.inspectConversationRequest(
              z
                .object({
                  modelId: z.string().optional(),
                  workspaceGuard: z.enum(["ask", "allow"]).optional(),
                  locale: z.string().optional(),
                })
                .strict()
                .parse(input) as ModelConversationRequest,
            ),
          ),
          list: method(READ, async (input) => {
            schema.empty.parse(input);
            return owner.list();
          }),
          getDefault: method(READ, async (input) => {
            schema.empty.parse(input);
            return owner.getDefault();
          }),
          resolve: method(READ, async (input) =>
            owner.resolveProfile(schema.target.parse(input).id),
          ),
          supportsImages: method(READ, async (input) => {
            const value = z
              .object({ id: schema.id, model: schema.id })
              .strict()
              .parse(input);
            return owner.supportsImages(value.id, value.model);
          }),
        },
        events: { changed },
      },
      "yomni.models.operations": {
        ...MODEL_OPERATIONS_CONTRACT,
        methods: {
          save: method(WRITE, async (input) =>
            owner.save(
              schema.saveProfile.parse(input) as SaveModelProfileInput,
            ),
          ),
          setEnabled: method(WRITE, async (input) => {
            const value = z
              .object({ id: schema.id, enabled: z.boolean() })
              .strict()
              .parse(input);
            const result = await owner.profiles.setEnabled(
              value.id,
              value.enabled,
            );
            owner.changed();
            return result;
          }),
          delete: method(WRITE, async (input) => {
            await owner.profiles.delete(schema.target.parse(input).id);
            owner.changed();
          }),
          rename: method(WRITE, async (input) => {
            const value = z
              .object({
                id: schema.id,
                name: z.string().trim().min(1).max(200),
              })
              .strict()
              .parse(input);
            const result = await owner.profiles.rename(value.id, value.name);
            owner.changed();
            return result;
          }),
          duplicate: method(WRITE, async (input) => {
            const value = z
              .object({
                id: schema.id,
                name: z.string().trim().min(1).max(200),
              })
              .strict()
              .parse(input);
            const result = await owner.profiles.duplicate(value.id, value.name);
            owner.changed();
            return result;
          }),
          refreshCatalog: {
            ...method(WRITE, async (input) => {
              schema.empty.parse(input);
              const result = await owner.catalog.refresh();
              owner.changed();
              return result;
            }),
            timeoutMs: 25_000,
          },
          setDefault: method(WRITE, async (input) => {
            const value = z
              .object({ selection: schema.selection.nullable() })
              .strict()
              .parse(input);
            await owner.setDefault(value.selection as ModelSelection | null);
          }),
        },
      },
      "yomni.models.catalog": {
        ...MODEL_CATALOG_CONTRACT,
        methods: {
          list: method(READ, async (input) => {
            schema.empty.parse(input);
            return owner.catalog.list();
          }),
        },
        events: { changed },
      },
      "yomni.models.selection": {
        ...MODEL_SELECTION_CONTRACT,
        methods: {
          resolveTransport: method(USE, async (input) => {
            const value = z
              .object({ profileId: schema.id, model: schema.id })
              .strict()
              .parse(input);
            return owner.resolveTransport(value.profileId, value.model);
          }),
          resolve: method(USE, async (input) =>
            owner.resolve(schema.selection.parse(input) as ModelSelection),
          ),
        },
      },
      "yomni.models.endpoints": {
        ...MODEL_ENDPOINT_SELECTION_CONTRACT,
        methods: {
          resolve: method(WRITE, async (input) =>
            owner.endpoint(
              z
                .object({
                  profileId: schema.id.optional(),
                  protocol: schema.protocol,
                  runtimeProvider: z
                    .object({ owner: schema.id, id: schema.id })
                    .strict()
                    .optional(),
                })
                .strict()
                .parse(input) as ModelEndpointSelection,
            ),
          ),
        },
      },
      "yomni.models.providers": {
        ...MODEL_PROVIDERS_CONTRACT,
        methods: {
          publish: method(PUBLISH, async (input, context) =>
            owner.providers.publish(
              schema.publication.parse(input) as ModelProviderPublication,
              context,
              new Set(
                (await owner.profiles.list()).map((profile) => profile.id),
              ),
            ),
          ),
          unpublish: method(PUBLISH, async (input, context) =>
            owner.providers.remove(
              schema.target.parse(input).id,
              context.caller,
            ),
          ),
        },
      },
      "yomni.models.credentials": {
        ...MODEL_CREDENTIALS_CONTRACT,
        methods: {
          resolve: method(CREDENTIALS, async (input) => {
            const value = z
              .object({
                id: schema.id,
                purpose: z.enum(["inference", "configuration"]).optional(),
              })
              .strict()
              .parse(input);
            const { apiKey, ...profile } = await owner.profiles.resolve(
              value.id,
            );
            if (!profile.enabled && value.purpose !== "configuration")
              throw new Error("Model profile is disabled");
            return { profile, apiKey };
          }),
        },
      },
    },
  };
};
