import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import {
  LOCAL_EMBEDDINGS_CATALOG_CONTRACT,
  LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT,
  LOCAL_EMBEDDINGS_INFERENCE_CONTRACT,
} from "@yomni/contracts/local-embeddings";
import { LocalEmbeddingsOwner } from "./owner";

const modelInput = z.object({ model: z.string().min(1) }).strict();
const embedInput = modelInput
  .extend({
    texts: z
      .array(z.string().trim().min(1).max(32000))
      .min(1)
      .max(64)
      .refine((rows) => rows.reduce((n, row) => n + row.length, 0) <= 200000),
  })
  .strict();
export const activate: PluginModule["activate"] = async (host) => {
  let revision = 0;
  const listeners = new Set<(value: { revision: number }) => void>();
  const owner = new LocalEmbeddingsOwner(
    join(host.storagePath, "embeddings"),
    host.signal,
    () => {
      const value = { revision: ++revision };
      for (const listener of listeners) listener(value);
    },
  );
  const calls = new Set<Promise<unknown>>();
  const installs = new Map<string, Promise<void>>();
  const flush = async () => {
    await Promise.allSettled([...calls]);
    await owner.flush();
  };
  host.lifetime.finalize(flush);
  host.lifetime.defer(async () => {
    await owner.close();
    await flush();
    listeners.clear();
  });
  const method = (
    permission: string,
    callback: PluginServiceMethod["call"],
    timeoutMs?: number,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    async call(input, context) {
      context.signal.throwIfAborted();
      const call = Promise.resolve().then(() => callback(input, context));
      calls.add(call);
      try {
        return await call;
      } finally {
        calls.delete(call);
      }
    },
  });
  const install = (model: string): Promise<void> => {
    const existing = installs.get(model);
    if (existing) return existing;
    const pending = (async () => {
      const tasks = host.public?.().tasks;
      if (!tasks)
        throw new Error(
          "Enable the public task service to install local embedding models",
        );
      const task = await tasks.submit<void>({
        title: `Install local embedding model · ${model}`,
        command: "yomni.local-embeddings.install.run",
        input: { model },
        scope: "plugin",
        key: `embedding-install:${model}`,
        notify: "on-failure",
      });
      await task.result();
    })().finally(() => installs.delete(model));
    installs.set(model, pending);
    return pending;
  };
  return {
    commands: [
      {
        id: "yomni.local-embeddings.install.run",
        title: "Install local embedding model",
        visibility: "private",
        readOnly: false,
        requiredPermissions: [
          "yomni.models.write",
          "yomni.process.spawn",
          "yomni.network.fetch",
          "yomni.storage.read",
          "yomni.storage.write",
        ],
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: { model: { type: "string", minLength: 1 } },
          required: ["model"],
        },
        async run(input, execution) {
          if (!execution.task)
            throw new Error("Local model installation requires a managed task");
          const value = modelInput.parse(input);
          await owner.install(value.model, execution.task);
          return null;
        },
      },
    ],
    services: {
      "yomni.local-embeddings.catalog": {
        ...LOCAL_EMBEDDINGS_CATALOG_CONTRACT,
        methods: {
          list: method("yomni.models.read", async (input) => {
            z.object({}).strict().parse(input);
            return owner.list();
          }),
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.models.read"],
            subscribe(emit) {
              listeners.add(emit);
              return () => listeners.delete(emit);
            },
          },
        },
      },
      "yomni.local-embeddings.operations": {
        ...LOCAL_EMBEDDINGS_OPERATIONS_CONTRACT,
        methods: {
          install: method(
            "yomni.models.write",
            async (input) => install(modelInput.parse(input).model),
            1800000,
          ),
          setEnabled: method("yomni.models.write", async (input) => {
            const value = modelInput
              .extend({ enabled: z.boolean() })
              .strict()
              .parse(input);
            await owner.setEnabled(value.model, value.enabled);
          }),
        },
      },
      "yomni.local-embeddings.inference": {
        ...LOCAL_EMBEDDINGS_INFERENCE_CONTRACT,
        methods: {
          embed: method(
            "yomni.models.generate",
            async (input, context) => {
              assertServiceCallPermissions(context, ["yomni.models.generate"]);
              const value = embedInput.parse(input);
              return owner.embed(value.model, value.texts, context.signal);
            },
            120000,
          ),
        },
      },
    },
  };
};
