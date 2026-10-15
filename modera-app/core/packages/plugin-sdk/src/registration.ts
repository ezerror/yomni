import type {
  PluginCommandContribution,
  PluginContext,
  PluginContributions,
  PluginModule,
  PluginUiContribution,
  PluginMenuSlot,
  PluginMenuContribution,
} from "@modera/contracts";

/** A callable command uses the same contract in registration and host dispatch. */
export type RegisteredCommand = Pick<
  PluginCommandContribution,
  "id" | "title" | "visibility" | "readOnly"
> &
  Required<
    Pick<
      PluginCommandContribution,
      "requiredPermissions" | "inputSchema" | "run"
    >
  >;

export interface PluginRegistration {
  readonly context: PluginContext;
  readonly commands: { register(command: RegisteredCommand): void };
  readonly ui: {
    readonly slots: { register(slot: PluginMenuSlot): void };
    register(contribution: PluginMenuContribution): void;
    register(
      contribution: Omit<PluginUiContribution, "slot"> & {
        slot: "ui.panel" | PluginUiContribution["slot"];
      },
    ): void;
  };
}

/** Registration is activation-owned; the host publishes and validates the collected entries. */
export function definePlugin(
  setup: (modera: PluginRegistration) => void | Promise<void>,
): PluginModule {
  return {
    async activate(context) {
      const commands: PluginCommandContribution[] = [];
      const ui: PluginUiContribution[] = [];
      const uiSlots: PluginMenuSlot[] = [];
      const uiMenus: PluginMenuContribution[] = [];
      let collecting = true;
      const check = () => {
        if (!collecting)
          throw new Error("Registration is only allowed during activation");
      };
      try {
        await setup({
          context,
          commands: {
            register(command) {
              check();
              commands.push({ ...command });
            },
          },
          ui: {
            slots: {
              register(slot) {
                check();
                uiSlots.push(slot);
              },
            },
            register(contribution) {
              check();
              if ("command" in contribution) {
                uiMenus.push(contribution);
                return;
              }
              ui.push({
                ...contribution,
                slot:
                  contribution.slot === "ui.panel"
                    ? "panel"
                    : contribution.slot,
              });
            },
          },
        });
      } finally {
        collecting = false;
      }
      return { commands, ui, uiSlots, uiMenus } satisfies PluginContributions;
    },
  };
}
