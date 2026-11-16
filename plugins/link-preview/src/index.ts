import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import { LINK_PREVIEW_CONTRACT } from "@yomni/contracts/link-preview";
import { networkFetch } from "@yomni/plugin-sdk/network-transport";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { z } from "zod";
import { LinkPreviewService } from "./link-preview-service";
import manifest from "../yomni-manifest.json";
export const activate: PluginModule["activate"] = async (host) => {
  const service = new LinkPreviewService(
    networkFetch(host.services!.network!, { signal: host.signal }),
    undefined,
    host.signal,
  );
  host.lifetime.finalize(() => service.flush());
  host.lifetime.defer(() => service.close());
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.link-preview.metadata": {
        ...LINK_PREVIEW_CONTRACT,
        methods: {
          get: {
            requiredPermissions: ["yomni.link-preview.read"],
            call: async (input, context) => {
              assertServiceCallPermissions(context, ["yomni.link-preview.read"], {
                readOnly: true,
              });
              return service.get(
                z
                  .object({ url: z.string().min(1).max(4000) })
                  .strict()
                  .parse(input).url,
              );
            },
          },
        },
      },
    },
  };
};
