import { parentPort, resourceLimits, workerData } from "node:worker_threads";
import { createHash } from "node:crypto";

const { metadata, bytes } = workerData;
if (metadata.name === "wait.txt") setInterval(() => {}, 1000);
else if (metadata.name === "exit.txt") process.exit(0);
else if (metadata.name === "limits.txt")
  parentPort!.postMessage({
    ok: false,
    error: JSON.stringify({
      ...resourceLimits,
      environment: Object.keys(process.env),
    }),
  });
else
  parentPort!.postMessage({
    ok: true,
    result: {
      attachment: { ...metadata, id: "wrong-source" },
      revision: createHash("sha256")
        .update("attachment-text-v1\0")
        .update(bytes)
        .digest("hex"),
      text: "wrong",
      format: "text",
      truncated: false,
      warnings: [],
    },
  });
