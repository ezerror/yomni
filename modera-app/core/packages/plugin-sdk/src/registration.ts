import type {
  PluginCommandContribution,
  PluginContext,
  PluginContributions,
  PluginModule,
  PluginUiContribution,
  PluginKindDefinition,
  PluginSlotDefinition,
  PluginSlotContribution,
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
  readonly kinds: { define(kind: PluginKindDefinition): void };
  readonly slots: {
    define(slot: PluginSlotDefinition): void;
    contribute(contribution: PluginSlotContribution): void;
  };
  readonly ui: {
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
      const kinds: PluginKindDefinition[] = [];
      const slots: PluginSlotDefinition[] = [];
      const slotContributions: PluginSlotContribution[] = [];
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
          kinds: {
            define(kind) {
              check();
              kinds.push(kind);
            },
          },
          slots: {
            define(slot) {
              check();
              slots.push(slot);
            },
            contribute(contribution) {
              check();
              slotContributions.push(contribution);
            },
          },
          ui: {
            register(contribution) {
              check();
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
      return {
        commands,
        ui,
        kinds,
        slots,
        slotContributions,
      } satisfies PluginContributions;
    },
  };
}
