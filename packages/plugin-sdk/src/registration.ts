import type {
  PluginCommandContribution,
  PluginContext,
  PluginContributions,
  PluginModule,
  PluginUiContribution,
  PluginUiRenderer,
  PluginKindDefinition,
  PluginSlotDefinition,
  PluginSlotContribution,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import { withYomniRegistration } from "./yomni-binding";

/** A callable command uses the same contract in registration and host dispatch. */
export type RegisteredCommand = Pick<
  PluginCommandContribution,
  | "id"
  | "title"
  | "visibility"
  | "readOnly"
  | "accountMenu"
  | "resolveAccountMenu"
> &
  Required<
    Pick<
      PluginCommandContribution,
      "requiredPermissions" | "inputSchema" | "run"
    >
  >;

export interface PluginRegistration<
  Context extends PluginContext = PluginContext,
> {
  readonly context: Context;
  readonly permissions: {
    define(permission: PluginPermissionDefinition): void;
  };
  readonly command: { register(command: RegisteredCommand): void };
  readonly providers: {
    define(
      capability: import("@yomni/contracts/plugin").PluginCapabilityDefinition,
    ): void;
    register(
      provider: import("@yomni/contracts/plugin").PluginProviderContribution,
    ): void;
  };
  readonly kinds: { define(kind: PluginKindDefinition): void };
  readonly slots: {
    define(slot: PluginSlotDefinition): void;
    contribute(contribution: PluginSlotContribution): void;
  };
  readonly ui: {
    renderer(contribution: PluginUiRenderer): void;
    register(
      contribution: Omit<PluginUiContribution, "slot"> & {
        slot: PluginUiContribution["slot"];
      },
    ): void;
  };
}

/** Registration is activation-owned; the host publishes and validates the collected entries. */
export function definePlugin<Context extends PluginContext = PluginContext>(
  setup: (
    yomni: PluginRegistration<Context>,
  ) => void | PluginContributions | Promise<void | PluginContributions>,
): PluginModule<Context> {
  return {
    async activate(context) {
      const commands: PluginCommandContribution[] = [];
      const capabilities: import("@yomni/contracts/plugin").PluginCapabilityDefinition[] =
        [];
      const providers: import("@yomni/contracts/plugin").PluginProviderContribution[] =
        [];
      const permissions: PluginPermissionDefinition[] = [];
      const renderers: PluginUiRenderer[] = [];
      const ui: PluginUiContribution[] = [];
      const kinds: PluginKindDefinition[] = [];
      const slots: PluginSlotDefinition[] = [];
      const slotContributions: PluginSlotContribution[] = [];
      let extras: PluginContributions | void;
      let collecting = true;
      const check = () => {
        if (!collecting)
          throw new Error("Registration is only allowed during activation");
      };
      try {
        const registration: PluginRegistration<Context> = {
          context,
          permissions: {
            define(permission) {
              check();
              permissions.push(permission);
            },
          },
          providers: {
            define(value) {
              check();
              capabilities.push(value);
            },
            register(value) {
              check();
              providers.push(value);
            },
          },
          command: {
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
            renderer(contribution) {
              check();
              renderers.push(contribution);
            },
            register(contribution) {
              check();
              ui.push(contribution);
            },
          },
        };
        extras = await withYomniRegistration(context, registration, () =>
          setup(registration),
        );
      } finally {
        collecting = false;
      }
      return {
        ...extras,
        permissions: [...(extras?.permissions ?? []), ...permissions],
        capabilities: [...(extras?.capabilities ?? []), ...capabilities],
        providers: [...(extras?.providers ?? []), ...providers],
        commands: [...(extras?.commands ?? []), ...commands],
        renderers: [...(extras?.renderers ?? []), ...renderers],
        ui: [...(extras?.ui ?? []), ...ui],
        kinds: [...(extras?.kinds ?? []), ...kinds],
        slots: [...(extras?.slots ?? []), ...slots],
        slotContributions: [
          ...(extras?.slotContributions ?? []),
          ...slotContributions,
        ],
      } satisfies PluginContributions;
    },
  };
}
