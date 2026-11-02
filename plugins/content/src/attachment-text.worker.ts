import { parentPort, workerData } from "node:worker_threads";
import { extractAttachmentText } from "./attachment-text";
import type { Attachment } from "@anypal/contracts";

const { metadata, bytes } = workerData as {
  metadata: Attachment;
  bytes: Uint8Array;
};
void extractAttachmentText(metadata, Buffer.from(bytes)).then(
  (result) => parentPort!.postMessage({ ok: true, result }),
  (error) =>
    parentPort!.postMessage({
      ok: false,
      error: String(error instanceof Error ? error.message : error).slice(
        0,
        1000,
      ),
    }),
);
