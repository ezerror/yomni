import type { PluginContext, PluginService } from "@yomni/contracts/plugin";
import {
  FILESYSTEM_BYTES_CONTRACT,
  FILESYSTEM_MAX_READ_BYTES,
} from "@yomni/contracts/filesystem";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { open, readTarget, withFileCommands } from "./files";

export function createFilesystemByteService(
  host: PluginContext,
): PluginService {
  return {
    ...FILESYSTEM_BYTES_CONTRACT,
    methods: {
      read: {
        requiredPermissions: ["yomni.fs.read"],
        async call(raw, context) {
          assertServiceCallPermissions(context, ["yomni.fs.read"], {
            readOnly: true,
          });
          const input = raw as {
            workspacePath?: unknown;
            path?: unknown;
            maxBytes?: unknown;
          };
          if (
            !input ||
            typeof input.workspacePath !== "string" ||
            !input.workspacePath ||
            typeof input.path !== "string" ||
            !input.path
          )
            throw new Error("Choose a workspace and file to read.");
          const maxBytes = input.maxBytes ?? FILESYSTEM_MAX_READ_BYTES;
          if (
            typeof maxBytes !== "number" ||
            !Number.isSafeInteger(maxBytes) ||
            maxBytes <= 0 ||
            maxBytes > FILESYSTEM_MAX_READ_BYTES
          )
            throw new Error("Choose a file no larger than 32 MiB.");
          const commands = host.command?.({
            ...(context.projectId ? { projectId: context.projectId } : {}),
            workspacePath: input.workspacePath,
            sessionId: context.sessionId ?? "",
            runId: "",
            signal: context.signal,
          });
          if (!commands)
            throw new Error("The filesystem command provider is unavailable.");
          return withFileCommands(commands, async () => {
            context.signal.throwIfAborted();
            const { target } = await readTarget(
              input.workspacePath as string,
              input.path as string,
            );
            const file = await open(target, "r");
            try {
              const info = await file.stat();
              if (info.size > maxBytes)
                throw new Error("Choose a file no larger than 32 MiB.");
              const bytes = Buffer.alloc(info.size);
              let offset = 0;
              while (offset < bytes.length) {
                context.signal.throwIfAborted();
                const chunk = await file.read(
                  bytes,
                  offset,
                  Math.min(1048576, bytes.length - offset),
                  offset,
                );
                if (!chunk.bytesRead)
                  throw new Error(
                    "The file changed while reading. Open it again.",
                  );
                offset += chunk.bytesRead;
              }
              await file.stat();
              return { bytes: Uint8Array.from(bytes) };
            } finally {
              await file.close();
            }
          });
        },
      },
    },
  };
}
