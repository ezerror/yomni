import {
  RESOURCE_COMMAND_DEFINITIONS,
  type PluginCommandContribution,
} from "@modera/contracts";
import { open } from "@modera/plugin-sdk/workspace-fs";
import type { PluginRuntime } from "@modera/plugin-host";
import type { ToolContext } from "@modera/contracts";
import {
  imageReferencePath,
  imageType,
  saveImageArtifact,
  prepareImageOutput,
  assertImageReferenceScope,
  discardImageArtifact,
} from "../../infrastructure/image-artifacts";
import { readExactFile } from "../../infrastructure/read-exact-file";

/** Bounded image resources are shared by plugins and native connection protocols. */
export function registerResourceCommands(
  runtime: PluginRuntime,
  attachment: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  const lifetime = new AbortController();
  const decode = async (bytes: Buffer) => {
    imageType(bytes);
    const { nativeImage } = await import("electron");
    if (nativeImage.createFromBuffer(bytes).isEmpty())
      throw new Error("Invalid image resource");
  };
  const handlers: Record<string, PluginCommandContribution["run"]> = {
    "pal.host.resources.prepare-image-output": async (_input, { context }) => {
      context.signal.throwIfAborted();
      if (!context.workspacePath) throw new Error("Workspace required");
      await prepareImageOutput(context.workspacePath, context.sessionId);
      context.signal.throwIfAborted();
    },
    "pal.host.resources.read-image": async (input, { context, callers }) => {
      context.signal.throwIfAborted();
      if (!context.workspacePath) throw new Error("Workspace required");
      const { path } = input as { path: string };
      let bytes: Buffer;
      if (path.startsWith("attachment:")) {
        if (!/^attachment:[0-9a-f-]{36}$/.test(path))
          throw new Error("Invalid attachment reference");
        bytes = await attachment(path.slice(11), context);
      } else {
        await assertImageReferenceScope(
          path,
          context.sessionId,
          callers?.at(-1),
          context.workspacePath,
        );
        const handle = await open(
          await imageReferencePath(context.workspacePath, path),
          "r",
        );
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > 25 * 1024 * 1024)
            throw new Error("Image resource too large");
          bytes = await readExactFile(
            handle,
            info.size,
            "Image resource changed",
          );
        } finally {
          await handle.close();
        }
      }
      await decode(bytes);
      context.signal.throwIfAborted();
      return { mimeType: imageType(bytes), data: bytes.toString("base64") };
    },
    "pal.host.resources.save-image": async (
      input,
      { context, callers, onResult },
    ) => {
      context.signal.throwIfAborted();
      if (!context.workspacePath) throw new Error("Workspace required");
      const selected = input as {
        data: string;
        metadata?: Record<string, unknown>;
      };
      const bytes = Buffer.from(selected.data, "base64");
      await decode(bytes);
      const result = await saveImageArtifact(
        bytes,
        context.workspacePath,
        {
          ...selected.metadata,
          owner: callers?.at(-1),
          sessionId: context.sessionId,
        },
        context.signal,
        context.sessionId,
      );
      onResult?.((accepted) => {
        if (!accepted)
          void discardImageArtifact(result.path).catch((error) =>
            console.warn("[resource cleanup]", error),
          );
      });
      return result;
    },
  };
  const dispose = runtime.commands.register(
    "pal.host.resources",
    RESOURCE_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      run: handlers[definition.id]!,
    })),
    lifetime.signal,
    true,
  );
  return () => {
    lifetime.abort();
    dispose();
  };
}
