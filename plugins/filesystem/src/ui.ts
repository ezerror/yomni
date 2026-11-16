import type { PluginCommandDeclaration } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import type { PluginRegistration } from "@yomni/plugin-sdk";
export function registerPresentation(yomni: PluginRegistration) {
  for (const contribution of manifest.declarations.consumes.slots)
    yomni.slots.contribute(contribution);
  const definition = manifest.declarations.provides.commands.find(
    (c) => c.id === "yomni.filesystem.presentation.read",
  )!;
  yomni.command.register({
    ...(definition as PluginCommandDeclaration),
    requiredPermissions: definition.requiredPermissions,
    inputSchema: definition.inputSchema,
    async run(_input, { request }) {
      if (
        !request.tool ||
        ![
          "filesystem_create",
          "filesystem_replace_edit",
          "filesystem_copy",
        ].includes(request.tool.name)
      )
        throw new Error("File tool presentation binding required");
      if (!request.tool.result)
        throw new Error("File change preview unavailable");
      return {
        title: request.locale.startsWith("zh") ? "文件变更" : "File changes",
        data: {
          ...JSON.parse(request.tool.result),
          approval: !!request.approvalId,
        },
      };
    },
  });
}
