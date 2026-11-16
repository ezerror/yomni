import { join } from "node:path";
import { onTestFinished } from "vitest";
import { PluginRuntime } from "@yomni/plugin-host";
import {
  AttachmentClient,
  ATTACHMENT_CONTENT_CONTRACT,
  ATTACHMENT_CATALOG_CONTRACT,
  ATTACHMENT_UPLOADS_CONTRACT,
  ATTACHMENT_IMPORTS_CONTRACT,
  ATTACHMENT_MATERIALS_READ_CONTRACT,
  ATTACHMENT_MATERIALS_WRITE_CONTRACT,
} from "@yomni/plugin-sdk/attachments";
import { builtPlugin } from "../built-plugin";

export async function attachmentOwnerSource() {
  return (await builtPlugin("yomni.content")).source;
}
export function connectAttachmentClient(
  runtime: Pick<PluginRuntime, "services">,
) {
  const definitions = [
    ["content", "yomni.content.attachments", ATTACHMENT_CONTENT_CONTRACT],
    ["catalog", "yomni.content.catalog", ATTACHMENT_CATALOG_CONTRACT],
    ["uploads", "yomni.content.uploads", ATTACHMENT_UPLOADS_CONTRACT],
    ["imports", "yomni.content.imports", ATTACHMENT_IMPORTS_CONTRACT],
    [
      "materialsRead",
      "yomni.content.materials.read",
      ATTACHMENT_MATERIALS_READ_CONTRACT,
    ],
    [
      "materialsWrite",
      "yomni.content.materials.write",
      ATTACHMENT_MATERIALS_WRITE_CONTRACT,
    ],
  ] as const;
  return new AttachmentClient(
    Object.fromEntries(
      definitions.map(([alias, service, contract]) => [
        alias,
        runtime.services.hostHandle(
          { provider: "yomni.content", service },
          contract,
        ),
      ]),
    ),
  );
}
/** Standard locked package and public client; host tests never construct its private store. */
export async function createAttachmentClient(
  root: string,
): Promise<AttachmentClient> {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  onTestFinished(() => runtime.close());
  const source = await attachmentOwnerSource();
  runtime.add(source);
  await runtime.reconcile(new Set([source.manifest.id]));
  return connectAttachmentClient(runtime);
}
