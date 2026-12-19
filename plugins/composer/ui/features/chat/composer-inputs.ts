import { createContext } from "react";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";

/** Share only the in-flight reads of this input's own mounted controls.
 * Actions, hidden controls and modes without a surface still query the host. */
export function composerInputs(items: readonly PluginUiDescriptor[]) {
  const pending = new Map<string, Promise<PluginUiView>>();
  return {
    items,
    onRead(id: string, result: Promise<PluginUiView>) {
      pending.set(id, result);
      const clear = () => {
        if (pending.get(id) === result) pending.delete(id);
      };
      void result.then(clear, clear);
    },
    reading: (id: string) => pending.get(id),
  };
}

export const ComposerInputs = createContext<ReturnType<typeof composerInputs> | undefined>(undefined);
