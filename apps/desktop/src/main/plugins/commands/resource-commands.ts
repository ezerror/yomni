import {
  RESOURCE_COMMAND_DEFINITIONS,
  type PluginCommandContribution,
} from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";
import type { ToolContext } from "@anypal/contracts";
import {
  readResource,
  prepareResourceOutput,
  saveResourceArtifact,
  discardResourceArtifact,
} from "../../infrastructure/resource-artifacts";

/** Bounded binary resources; format and generation policy belong to callers. */
export function registerResourceCommands(
  runtime: PluginRuntime,
  attachment: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  const lifetime = new AbortController();
  const owner = (callers?: readonly string[]) => {
    const id = callers?.at(-1);
    if (!id) throw new Error("Resource owner required");
    return id;
  };
  const handlers: Record<string, PluginCommandContribution["run"]> = {
    "pal.host.resources.prepare": async (_input, { context, callers }) => {
      await prepareResourceOutput(owner(callers), context);
    },
    "pal.host.resources.read": async (input, { context, callers }) => ({
      data: (
        await readResource(
          (input as { path: string }).path,
          context,
          owner(callers),
          attachment,
        )
      ).toString("base64"),
    }),
    "pal.host.resources.save": async (
      input,
      { context, callers, onResult },
    ) => {
      const id = owner(callers);
      const result = await saveResourceArtifact(
        id,
        context,
        input as Parameters<typeof saveResourceArtifact>[2],
      );
      onResult?.((accepted) => {
        if (!accepted)
          void discardResourceArtifact(result.path, id, context).catch(
            (error) => console.warn("[resource cleanup]", error),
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
