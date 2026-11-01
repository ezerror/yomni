import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@anypal/contracts/plugin";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceResult,
  type ModelInferenceOutputEvent,
} from "@anypal/contracts/model-inference";
import manifest from "../pal-manifest.json";
import { inference } from "./inference";

export const activate: PluginModule["activate"] = async (host) => {
  await host.services!.registry!.call("publish", {
    id: "api",
    kind: "api",
    protocols: ["openai-chat", "anthropic-messages"],
    profiles: [],
    service: { id: `${host.pluginId}.inference`, ...MODEL_INFERENCE_CONTRACT },
  });
  host.signal.throwIfAborted();
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${host.pluginId}.inference`]: {
        ...MODEL_INFERENCE_CONTRACT,
        methods: {
          generate: {
            requiredPermissions: ["pal.model-api.use", "pal.network.fetch"],
            timeoutMs: 1_800_000,
            stream: (input, context) => inference(host, input, context),
            async call(input, context): Promise<ModelInferenceResult> {
              const events: ModelInferenceOutputEvent[] = [];
              for await (const event of inference(host, input, context)) {
                if (event.type === "error")
                  return { events, error: event.error };
                if (event.type !== "transport-retry") events.push(event);
              }
              return { events };
            },
          },
        },
      },
    },
  };
};
