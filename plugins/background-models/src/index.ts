import type {
  PluginModule,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import {
  BACKGROUND_MODEL_CATALOG_CONTRACT,
  BACKGROUND_MODEL_INFERENCE_CONTRACT,
  BACKGROUND_MODEL_WORKERS_CONTRACT,
} from "@yomni/contracts/background-models";
import { z } from "zod";
import { BackgroundModels } from "./background-models";
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new BackgroundModels(host);
  host.lifetime.defer(() => owner.close());
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
    timeoutMs?: number,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    call,
  });
  const empty = z.object({}).strict();
  return {
    services: {
      "yomni.background-models.catalog": {
        ...BACKGROUND_MODEL_CATALOG_CONTRACT,
        methods: {
          list: method("yomni.models.read", async (input, context) => {
            empty.parse(input);
            return owner.list(context);
          }),
          listTextModels: method("yomni.models.read", async (input, context) => {
            empty.parse(input);
            return owner.listTextModels(context);
          }),
          listEmbeddings: method("yomni.models.read", async (input, context) => {
            empty.parse(input);
            return owner.listEmbeddings(context);
          }),
        },
      },
      "yomni.background-models.inference": {
        ...BACKGROUND_MODEL_INFERENCE_CONTRACT,
        methods: {
          complete: method(
            "yomni.models.generate",
            (input, context) => owner.complete(input, context),
            1800000,
          ),
          embed: method(
            "yomni.models.generate",
            (input, context) => owner.embed(input, context),
            120000,
          ),
        },
      },
      "yomni.background-models.workers": {
        ...BACKGROUND_MODEL_WORKERS_CONTRACT,
        methods: {
          lease: method("yomni.models.generate", (input, context) =>
            owner.lease(input, context),
          ),
        },
      },
    },
  };
};
