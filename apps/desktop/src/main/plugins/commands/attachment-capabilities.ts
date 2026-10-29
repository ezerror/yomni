import {
  ATTACHMENT_AUDIO_CAPABILITY,
  ATTACHMENT_DOCUMENT_CAPABILITY,
} from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";

/** Document and speech plugins implement the same public contracts as third parties. */
export function registerAttachmentCapabilities(runtime: PluginRuntime): void {
  runtime.providers.register(
    "pal.host.attachments",
    [ATTACHMENT_DOCUMENT_CAPABILITY, ATTACHMENT_AUDIO_CAPABILITY],
    [],
    new AbortController().signal,
    true,
  );
}
