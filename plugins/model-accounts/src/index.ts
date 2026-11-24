import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import {
  MODEL_ACCOUNTS_CONTRACT,
  MODEL_ACCOUNT_OPERATIONS_CONTRACT,
  MODEL_ACCOUNT_LOGIN_CONTRACT,
  type VendorLoginEvent,
} from "@yomni/contracts/model-accounts";
import type { ModelCatalogSnapshot } from "@yomni/contracts/model-profiles";
import { MODEL_INFERENCE_CONTRACT } from "@yomni/contracts/model-inference";
import { MODEL_WORKER_TRANSPORT_CONTRACT } from "@yomni/contracts/model-background-transport";
import { modelInferenceService } from "@yomni/model-transport";
import manifest from "../yomni-manifest.json";
import { AccountStore, type SecretCodec } from "./account-store";
import { AccountService } from "./account-service";
import { inference } from "./inference";
import { AccountWorkerTransport } from "./worker-transport";

const READ = "yomni.model-accounts.read";
const WRITE = "yomni.model-accounts.write";
const id = z.string().trim().min(1).max(200);
const target = z.object({ accountId: id }).strict();
const loginTarget = z.object({ loginId: id }).strict();
const empty = z.object({}).strict();

function secrets(service: () => ServiceHandle | undefined): SecretCodec {
  const call = async (method: string, input: unknown) => {
    const handle = service();
    if (!handle)
      throw new Error(
        "Enable a secure-storage provider to use account credentials",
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
        throw new Error("Configure the system credential store to sign in");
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

/** Account state, OAuth collections and credential persistence belong to this activation. */
export const activate: PluginModule["activate"] = async (host) => {
  const changedListeners = new Set<(value: unknown) => void>();
  const loginListeners = new Set<{
    caller: string;
    ownerSignal: AbortSignal | undefined;
    emit(value: unknown): void;
  }>();
  const pending = new Set<Promise<unknown>>();
  let revision = 0;
  let closed = false;
  let publishing = Promise.resolve();
  const changed = () => {
    const value = { revision: ++revision };
    for (const emit of changedListeners) emit(value);
  };
  const publish = (): Promise<void> => {
    const next = publishing
      .catch(() => {})
      .then(async () => {
        if (host.signal.aborted || closed) return;
        await host.services!.registry!.call("publish", {
          id: "accounts",
          kind: "account",
          profiles: await accounts.profiles(),
          service: {
            id: `${host.pluginId}.inference`,
            ...MODEL_INFERENCE_CONTRACT,
          },
          workerTransport: {
            id: `${host.pluginId}.worker-transport`,
            ...MODEL_WORKER_TRANSPORT_CONTRACT,
          },
          workerProtocols: ["openai-responses", "anthropic-messages"],
        });
        changed();
      });
    publishing = next;
    return next;
  };
  const emitLogin = (event: VendorLoginEvent) => {
    const emit = () => {
      for (const listener of loginListeners) {
        try {
          accounts.status(event.loginId, listener.caller, listener.ownerSignal);
          listener.emit(event);
        } catch {
          /* Login events belong to the activation that started them. */
        }
      }
    };
    if (["done", "cancelled", "error"].includes(event.type)) {
      void publish().then(emit, emit);
    } else emit();
  };
  let catalogSnapshot: Promise<ModelCatalogSnapshot> | undefined;
  const readCatalog = () =>
    (catalogSnapshot ??= (async () => {
      const catalog = host.services?.catalog;
      return catalog
        ? ((await catalog.call("list", {})) as ModelCatalogSnapshot)
        : { source: "", updatedAt: "", models: [] };
    })().catch((error) => {
      catalogSnapshot = undefined;
      throw error;
    }));
  const accounts = new AccountService(
    new AccountStore(
      join(host.storagePath, "accounts.json"),
      secrets(() => host.services?.secureStorage),
    ),
    emitLogin,
    async (url) => {
      const shell = host.services?.shell;
      if (!shell)
        throw new Error("Enable a system URL handler to open the sign-in page");
      await shell.call("openExternal", { url });
    },
    undefined,
    { list: readCatalog },
    host.signal,
    () => {
      void publish().catch(() => {});
    },
    { owner: host.pluginId, id: "accounts" },
  );
  const workers = new AccountWorkerTransport(host, accounts);
  const close = async () => {
    if (closed) return;
    closed = true;
    await workers.close();
    await accounts.close();
    await Promise.allSettled([...pending]);
    await publishing.catch(() => {});
  };
  host.lifetime.finalize(close);
  host.lifetime.defer(async () => {
    await close();
    changedListeners.clear();
    loginListeners.clear();
  });
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, context) {
      context.signal.throwIfAborted();
      if (closed) throw new Error("Account owner is closed");
      const result = Promise.resolve().then(() => call(input, context));
      pending.add(result);
      try {
        return await result;
      } finally {
        pending.delete(result);
      }
    },
  });
  const write = (call: PluginServiceMethod["call"]): PluginServiceMethod =>
    method(WRITE, async (input, context) => {
      const result = await call(input, context);
      await publish();
      return result;
    });
  await publish();
  host.signal.throwIfAborted();
  const catalog = host.services?.catalog;
  if (catalog) {
    const events = catalog.subscribe("changed", { signal: host.signal });
    void (async () => {
      for await (const _event of events) {
        catalogSnapshot = undefined;
        await publish();
      }
    })().catch(() => {});
    host.lifetime.defer(async () => {
      await events.return?.();
    });
  }
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${host.pluginId}.catalog`]: {
        ...MODEL_ACCOUNTS_CONTRACT,
        methods: {
          list: method(READ, async (input) => {
            empty.parse(input);
            return accounts.list();
          }),
          profiles: method(READ, async (input) => {
            empty.parse(input);
            return accounts.profiles();
          }),
          usage: method(READ, async (input) => {
            const value = z
              .object({
                accountId: z.string().min(1).max(200),
                refresh: z.boolean().optional(),
              })
              .strict()
              .parse(input);
            return accounts.usage(value.accountId, value.refresh);
          }),
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe: (emit) => {
              changedListeners.add(emit);
              return () => {
                changedListeners.delete(emit);
              };
            },
          },
        },
      },
      [`${host.pluginId}.operations`]: {
        ...MODEL_ACCOUNT_OPERATIONS_CONTRACT,
        methods: {
          remove: write(async (input) =>
            accounts.remove(target.parse(input).accountId),
          ),
          configure: write(async (input) => {
            const level = z.enum([
              "none",
              "minimal",
              "low",
              "medium",
              "high",
              "xhigh",
              "max",
              "default",
            ]);
            const value = z
              .object({
                accountId: id,
                modelId: id,
                configuration: z
                  .object({
                    alias: z.string().max(100).optional(),
                    supportsImages: z.boolean().optional(),
                    reasoningEfforts: z.array(level).min(1).max(8).optional(),
                    defaultReasoningEffort: level.optional(),
                  })
                  .strict(),
                budget: z
                  .object({
                    contextWindowTokens: z
                      .number()
                      .int()
                      .min(16000)
                      .max(2000000)
                      .optional(),
                    maxOutputTokens: z
                      .number()
                      .int()
                      .min(1)
                      .max(2000000)
                      .optional(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input);
            return accounts.configure(
              value.accountId,
              value.modelId,
              value.configuration as import("@yomni/contracts").ModelConfiguration,
              value.budget as import("@yomni/contracts").ModelRuntimeBudget,
            );
          }),
          refresh: {
            ...write(async (input, context) =>
              accounts.refresh(target.parse(input).accountId, context.signal),
            ),
            timeoutMs: 120_000,
          },
          rename: write(async (input) => {
            const value = z
              .object({
                accountId: id,
                label: z.string().trim().min(1).max(200),
              })
              .strict()
              .parse(input);
            return accounts.rename(value.accountId, value.label);
          }),
          setModels: write(async (input) => {
            const value = z
              .object({ accountId: id, modelIds: z.array(id).max(2000) })
              .strict()
              .parse(input);
            return accounts.setModels(value.accountId, value.modelIds);
          }),
          setEnabled: write(async (input) => {
            const value = z
              .object({ accountId: id, enabled: z.boolean() })
              .strict()
              .parse(input);
            return accounts.setEnabled(value.accountId, value.enabled);
          }),
        },
      },
      [`${host.pluginId}.login`]: {
        ...MODEL_ACCOUNT_LOGIN_CONTRACT,
        methods: {
          start: method(WRITE, async (input, context) =>
            accounts.start(
              z.object({ vendorId: id }).strict().parse(input).vendorId,
              context.caller,
              context.ownerSignal,
              context.authorizationSignal,
            ),
          ),
          status: method(WRITE, async (input, context) =>
            accounts.status(
              loginTarget.parse(input).loginId,
              context.caller,
              context.ownerSignal,
            ),
          ),
          respond: method(WRITE, async (input, context) => {
            const value = z
              .object({
                loginId: id,
                promptId: id,
                value: z.string().max(64_000),
              })
              .strict()
              .parse(input);
            accounts.respond(
              value.loginId,
              value.promptId,
              value.value,
              context.caller,
              context.ownerSignal,
            );
          }),
          cancel: method(WRITE, async (input, context) =>
            accounts.cancel(
              loginTarget.parse(input).loginId,
              context.caller,
              context.ownerSignal,
            ),
          ),
        },
        events: {
          login: {
            completion: true,
            requiredPermissions: [WRITE],
            subscribe(emit, context) {
              const listener = {
                caller: context.caller,
                ownerSignal: context.ownerSignal,
                emit,
              };
              loginListeners.add(listener);
              return () => {
                loginListeners.delete(listener);
              };
            },
          },
        },
      },
      [`${host.pluginId}.inference`]: modelInferenceService((input, context) =>
        inference(host, accounts, input, context),
      ),
      [`${host.pluginId}.worker-transport`]: {
        ...MODEL_WORKER_TRANSPORT_CONTRACT,
        methods: {
          lease: {
            requiredPermissions: ["yomni.models.generate"],
            call: (input, context) => workers.lease(input, context),
          },
        },
      },
    },
  };
};
