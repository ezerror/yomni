import type {
  PluginContext,
  PluginSlotContribution,
  PluginUiRenderer,
  ToolContext,
} from "@yomni/contracts";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import manifest from "../yomni-manifest.json";

const prefix = "yomni.agents.orchestration.";
const entry = prefix + "entry";
const panel = prefix + "panel";
const permissions = [
  "yomni.runs.delegate",
  "yomni.storage.read",
  "yomni.conversation-workflow.read",
] as const;
const commands = manifest.declarations.provides.commands.filter((command) =>
  command.id.startsWith(prefix),
);
const rolesFor = (roles: readonly { id: string; name: string }[]) =>
  roles.map(({ id, name }) => ({ id, name }));

export const orchestrationSlotContributions: readonly PluginSlotContribution[] =
  [
    {
      id: entry,
      target: { slot: "yomni.composer.before-input", version: 1 },
      content: { renderer: entry },
    },
    {
      id: panel,
      target: { slot: "yomni.app-conversations.panels", version: 1 },
      content: { renderer: panel },
    },
  ];

export function orchestrationRenderers(
  host: PluginContext & Pick<DesktopPluginCapabilities, "panels">,
  roles: (
    context: ToolContext,
  ) => Promise<readonly { id: string; name: string }[]>,
): PluginUiRenderer[] {
  return [
    {
      id: entry,
      scope: "conversation",
      actions: ["open"],
      requiredPermissions: permissions,
      async render(request, context) {
        const available = Boolean(
          context.projectId &&
            context.sessionId &&
            (await roles(context)).length,
        );
        const label = request.locale.startsWith("zh")
          ? "任务编排"
          : "Orchestration";
        return {
          title: "",
          hidden: !available,
          children: available
            ? [{ type: "button", quiet: true, label, action: "open" }]
            : [],
        };
      },
      async act(action, context) {
        if (action.id === "open" && (await roles(context)).length) {
          await host.panels?.open(panel, undefined, context);
        }
      },
    },
    {
      id: panel,
      scope: "conversation",
      restoreVersion: 1,
      frontend: "orchestration",
      commands: commands.map((command) => command.id),
      commandInvalidation: "manual",
      requiredPermissions: [
        ...new Set([
          ...permissions,
          ...commands.flatMap((command) => command.requiredPermissions),
        ]),
      ],
      async render(request, context) {
        return {
          title: request.locale.startsWith("zh") ? "任务编排" : "Orchestration",
          children: [],
          data: {
            roles: rolesFor(await roles(context)),
            sessionId: context.sessionId,
          },
          width: "wide",
        };
      },
    },
  ];
}
