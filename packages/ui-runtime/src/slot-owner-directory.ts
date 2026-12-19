import { createContext } from "react";
import { localizeMetadata } from "@yomni/contracts";
import type { PluginPresentationSnapshot } from "@yomni/contracts/plugin-catalog";
import type { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";

type Snapshot = Pick<PluginPresentationSnapshot, "plugins">;

/** Reuse just the display names from the authorized static tool directory.
 * Never give an outlet a catalogue or handles from a different platform. */
export function slotOwnerNames({ plugins }: Snapshot) {
  const manifests = plugins.map(plugin => plugin.manifest);
  let last: { locale: string; names: ReadonlyMap<string, string> } | undefined;
  return (locale: string) => {
    if (last?.locale === locale) return last.names;
    const names = new Map(manifests.map(manifest => [
      manifest.id, localizeMetadata(manifest, locale).name,
    ]));
    last = { locale, names };
    return names;
  };
}

export const SlotOwnerDirectory = createContext<{
  platform: ReturnType<typeof useApplicationPlatform>;
  projectId: string;
  sessionId: string;
  names: ReturnType<typeof slotOwnerNames> | undefined;
} | undefined>(undefined);
