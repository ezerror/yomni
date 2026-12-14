import { modelInferenceService } from "@yomni/model-transport";
import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceResult,
  type ModelInferenceOutputEvent,
} from "@yomni/contracts/model-inference";
import manifest from "../yomni-manifest.json";
import { inference } from "./inference";
import {
  MODEL_ENDPOINT_CONTRACT,
  MODEL_ENDPOINT_USAGE_CONTRACT,
} from "@yomni/contracts/model-endpoint";
import {
  API_USAGE_READ,
  ProviderUsageService,
  usageReadPermission,
} from "./account-usage";
import { discover, test } from "./configuration";
import { ApiBackgroundTransport } from "./background-transport";
import {
  MODEL_EMBEDDINGS_CONTRACT,
  MODEL_WORKER_TRANSPORT_CONTRACT,
} from "@yomni/contracts/model-background-transport";

export const activate: PluginModule["activate"] = async (host) => {
  const usagePermission = usageReadPermission(host.pluginId);
  const background = new ApiBackgroundTransport(host);
  const usage = new ProviderUsageService(host);
  host.lifetime.defer(() => usage.close());
  host.lifetime.defer(() => background.close());
  await host.services!.registry!.call("publish", {
    id: "api",
    kind: "api",
    protocols: ["openai-chat", "anthropic-messages", "openai-responses"],
    workerProtocols: ["anthropic-messages", "openai-responses"],
    profiles: [],
    service: { id: `${host.pluginId}.inference`, ...MODEL_INFERENCE_CONTRACT },
    endpoints: { id: `${host.pluginId}.endpoints`, ...MODEL_ENDPOINT_CONTRACT },
    embeddings: {
      id: `${host.pluginId}.embeddings`,
      ...MODEL_EMBEDDINGS_CONTRACT,
    },
    workerTransport: {
      id: `${host.pluginId}.worker-transport`,
      ...MODEL_WORKER_TRANSPORT_CONTRACT,
    },
  });
  host.signal.throwIfAborted();
  return {
    permissions: manifest.declarations.provides.permissions.map((permission) =>
      permission.id === API_USAGE_READ
        ? { ...permission, id: usagePermission }
        : permission,
    ) as PluginPermissionDefinition[],
    services: {
      [`${host.pluginId}.embeddings`]: {
        ...MODEL_EMBEDDINGS_CONTRACT,
        methods: {
          embed: {
            requiredPermissions: ["yomni.models.generate"],
            call: (input, context) => background.embed(input, context),
          },
        },
      },
      [`${host.pluginId}.worker-transport`]: {
        ...MODEL_WORKER_TRANSPORT_CONTRACT,
        methods: {
          lease: {
            requiredPermissions: ["yomni.models.generate"],
            call: (input, context) => background.lease(input, context),
          },
        },
      },
      [`${host.pluginId}.inference`]: modelInferenceService((input, context) =>
        inference(host, input, context),
      ),
      [`${host.pluginId}.endpoint-usage`]: {
        ...MODEL_ENDPOINT_USAGE_CONTRACT,
        methods: {
          snapshot: {
            requiredPermissions: [usagePermission],
            call: (input, context) => usage.snapshot(input, context),
          },
        },
      },
      [`${host.pluginId}.endpoints`]: {
        ...MODEL_ENDPOINT_CONTRACT,
        methods: {
          accountUsage: {
            requiredPermissions: ["yomni.models.write"],
            call: (input, context) => usage.read(input, context),
          },
          discover: {
            requiredPermissions: ["yomni.models.write"],
            call: (input, context) => discover(host, input, context),
          },
          test: {
            requiredPermissions: ["yomni.models.write"],
            call: (input, context) => test(host, input, context, background),
          },
        },
      },
    },
  };
};
