import type { PluginUiDescriptor } from "@yomni/contracts";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useActionBarLayoutOpen, type OverflowActionBarLabels } from "@yomni/ui/chat";
import { SlotOwnerDirectory, slotOwnerNames } from "./slot-owner-directory";
import { useContext, useEffect, useState } from "react";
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

type Directory = Promise<Parameters<typeof slotOwnerNames>[0]>;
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
    const client = scopedPlugins(projectId, sessionId, platform);
    read = client.presentation?.() ?? client.list();
    reads.set(key, read);
    const clear = () => reads.delete(key);
    void read.then(clear, clear);
  }
  return read;
}

const emptyNames: ReadonlyMap<string, string> = new Map();

export function useSlotOwnerNames(
  items: readonly PluginUiDescriptor[],
  projectId?: string | undefined,
  sessionId?: string | undefined,
  editor?: "grouped",
) {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const [local, setLocal] = useState<{
    platform: typeof platform;
    projectId: string | undefined;
    sessionId: string | undefined;
    names: ReturnType<typeof slotOwnerNames>;
  }>();
  const directory = useContext(SlotOwnerDirectory);
  const shared = directory?.platform === platform &&
    directory.projectId === (projectId ?? "") && directory.sessionId === (sessionId ?? "")
    ? directory : undefined;
  // Owner names only fill missing button labels inside the layout editor.
  // A nested contribution may have a different catalogue authority. Defer
  // that read until editing without borrowing the parent's directory.
  const editing = useActionBarLayoutOpen(editor === "grouped" && !shared);
  const ownerKey = shared || editing === false ? "" : [...new Set(items.map((item) => item.owner))].sort().join("\n");
  useEffect(() => {
    if (!ownerKey) return;
    let active = true;
    void loadNames(platform, projectId, sessionId).then(snapshot => {
      if (active) setLocal({ platform, projectId, sessionId, names: slotOwnerNames(snapshot) });
    }).catch(() => {});
    return () => { active = false; };
  }, [ownerKey, platform, projectId, sessionId]);
  if (shared) return shared.names?.(locale) ?? emptyNames;
  return local && ownerKey && local.platform === platform &&
    local.projectId === projectId && local.sessionId === sessionId
    ? local.names(locale) : emptyNames;
}
