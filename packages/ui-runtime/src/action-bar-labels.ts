import { localizeMetadata, type PluginUiDescriptor } from "@yomni/contracts";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { OverflowActionBarLabels } from "@yomni/ui/chat";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

type ActionBarArea = "footer" | "header" | "composer" | "voice" | "inline" | "floating" | "dock" | "environment" | "welcome";

const messages: Record<ActionBarArea, readonly [string, string, string, string]> = {
  footer: ["actionBar.more", "More actions", "actionBar.editFooter", "Edit sidebar footer"],
  header: ["actionBar.moreHeader", "More conversation actions", "actionBar.editHeader", "Edit conversation toolbar"],
  composer: ["actionBar.moreComposer", "More input controls", "actionBar.groupControls", "Controls"],
  voice: ["actionBar.moreVoice", "More voice controls", "actionBar.groupVoice", "Voice"],
  inline: ["actionBar.moreInline", "More input cards", "actionBar.groupInline", "Cards"],
  floating: ["actionBar.moreFloating", "More floating controls", "actionBar.groupFloating", "Floating"],
  dock: ["actionBar.moreDock", "More dock controls", "actionBar.groupDock", "Dock"],
  environment: ["actionBar.moreEnvironment", "More environment controls", "actionBar.groupEnvironment", "Environment"],
  welcome: ["actionBar.moreWelcome", "More choices", "", ""],
};

export function useActionBarLabels(area: ActionBarArea = "footer"): OverflowActionBarLabels {
  const { t } = useTranslation();
  const [moreKey, more, editKey, edit] = messages[area];
  return {
    more: t(moreKey, more),
    edit: editKey ? t(editKey, edit) : "",
    done: t("actionBar.done", "Done"),
    reset: t("actionBar.reset", "Restore defaults"),
    pinned: t("actionBar.pin", "Pin"),
    hidden: t("actionBar.hide", "Hide"),
    up: t("actionBar.moveUp", "Move up"),
    down: t("actionBar.moveDown", "Move down"),
    unnamed: t("actionBar.extension", "Extension"),
  };
}

type Directory = ReturnType<ReturnType<typeof scopedPlugins>["list"]>;
const directories = new WeakMap<object, Map<string, Directory>>();

function loadNames(platform: ReturnType<typeof useApplicationPlatform>, projectId?: string, sessionId?: string) {
  let reads = directories.get(platform);
  if (!reads) {
    reads = new Map();
    directories.set(platform, reads);
  }
  const key = JSON.stringify([projectId, sessionId]);
  let read = reads.get(key);
  if (!read) {
    read = scopedPlugins(projectId, sessionId, platform).list();
    reads.set(key, read);
    const clear = () => reads.delete(key);
    void read.then(clear, clear);
  }
  return read;
}

export function useSlotOwnerNames(
  items: readonly PluginUiDescriptor[],
  projectId?: string | undefined,
  sessionId?: string | undefined,
) {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const ownerKey = [...new Set(items.map((item) => item.owner))].sort().join("\n");
  useEffect(() => {
    if (!ownerKey) return;
    let active = true;
    void loadNames(platform, projectId, sessionId).then(({ plugins }) => {
      if (!active) return;
      setNames(new Map(plugins.map(({ manifest }) => [
        manifest.id,
        localizeMetadata(manifest, locale).name,
      ])));
    }).catch(() => {});
    return () => { active = false; };
  }, [locale, ownerKey, platform, projectId, sessionId]);
  return names;
}
