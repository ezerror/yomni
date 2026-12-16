import { PUBLIC_COMMAND_DEFINITIONS } from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import { registerFileNavigation } from "../../src/main/plugins/navigation/file-navigation-service";

/** The packaged terminal registers its panel even in tool-only fixtures. */
export function registerTerminalSurfaceCommands(runtime: PluginRuntime) {
  registerFileNavigation(runtime);
  runtime.commands.register(
    "yomni.host.interactions",
    PUBLIC_COMMAND_DEFINITIONS.filter(
      (definition) => definition.id === "yomni.toast.show",
    ).map((definition) => ({
      ...definition,
      run: async () => "fixture-toast",
    })),
    new AbortController().signal,
    true,
  );
}
