import { applicationKinds, applicationSlots } from "./application-slots";
import type { PluginModule } from "@anypal/contracts/plugin";
import { join } from "node:path";
import { z } from "zod";
import {
  APPLICATION_APPEARANCE_CONTRACT,
  APPLICATION_APPEARANCE_READ as READ,
  APPLICATION_APPEARANCE_WRITE as WRITE,
} from "@anypal/contracts/application-appearance";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import { AppearancePreferences } from "./appearance-preferences";
import {
  rootWindow,
  workspaceModeKinds,
  workspaceModeSlots,
} from "./window-contributions";

/** Owns the application composition; domain data stays with the declared service providers. */
export const activate: PluginModule["activate"] = async (host) => {
  const preferences = new AppearancePreferences(
    join(host.storagePath, "preferences.json"),
  );
  await preferences.initialize();
  return {
    kinds: [...workspaceModeKinds, ...applicationKinds],
    slots: [...workspaceModeSlots, ...applicationSlots],
    slotContributions: [rootWindow],
    permissions: [
      {
        id: READ,
        title: "Read application appearance",
        description:
          "View the application's current light, dark or system theme mode",
        scope: "global",
      },
      {
        id: WRITE,
        title: "Change application appearance",
        description: "Save the application's light, dark or system theme mode",
        scope: "global",
      },
    ],
    services: {
      "pal.app-shell.appearance": {
        ...APPLICATION_APPEARANCE_CONTRACT,
        methods: {
          snapshot: {
            requiredPermissions: [READ],
            async call(raw, context) {
              assertServiceCallPermissions(context, [READ], { readOnly: true });
              z.object({}).strict().parse(raw);
              return preferences.snapshot();
            },
          },
          setMode: {
            requiredPermissions: [WRITE],
            async call(raw, context) {
              assertServiceCallPermissions(context, [WRITE]);
              const { mode } = z
                .object({ mode: z.enum(["system", "light", "dark"]) })
                .strict()
                .parse(raw);
              return preferences.setMode(mode);
            },
          },
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe: (emit) => preferences.subscribe(emit),
          },
        },
      },
    },
  };
};
