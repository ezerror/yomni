import { useLayoutEffect, useState } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices, observeServiceEvents } from "@yomni/plugin-sdk/application-clients";
import { getComposerDraftController, publishComposerDraftController, type ChatComposerProps, type ComposerDraftController } from "@yomni/plugin-sdk/composer-ui";
import { PluginBeforeComposerSlot } from "@yomni/ui-runtime";
import { ActionBarLayoutProvider } from "@yomni/ui/chat";
import { useTranslation } from "react-i18next";
import { createComposerDraftStore } from "./app/composer-draft-store";
import { mountComposerAttachments } from "./app/composer-attachments";
import { mountComposerDraftEdits } from "./app/composer-draft-edits";
import { ChatComposer } from "./features/chat/ChatComposer";
import { PluginComposerSlot, PluginComposerDockSlot } from "./features/plugin-ui/PluginComposerSlot";
import "./features/chat/composer.css";

/** One data-owning controller is shared by this window/account's mounted input views. */
export default function ComposerView(props: ChatComposerProps) {
  const { t } = useTranslation();
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const accountKey = props.accountKey ?? "";
  const [controller, setController] = useState<ComposerDraftController>();
  useLayoutEffect(() => {
    let selected = getComposerDraftController(accountKey);
    if (!selected) {
      selected = createComposerDraftStore(accountKey);
      const stopAttachments = mountComposerAttachments(selected, platform);
      const stopEdits = mountComposerDraftEdits(selected, platform);
      selected.signal.addEventListener("abort", stopAttachments, { once: true });
      selected.signal.addEventListener("abort", stopEdits, { once: true });
      publishComposerDraftController(accountKey, selected);
    }
    const release = selected.retain();
    setController(selected);
    props.onDrafts?.(selected);
    return () => { props.onDrafts?.(undefined); release(); };
  }, [accountKey, platform]);
  useLayoutEffect(() => {
    if (!controller || controller.signal.aborted) return;
    let active = true;
    let known: ReadonlySet<string> | undefined;
    const accept = (event: import("@yomni/contracts").ProjectCatalogEvent) => {
      if (!active || controller.signal.aborted) return;
      const current = new Set(event.snapshot.items.map((item) => item.id));
      for (const id of known ?? []) if (!current.has(id)) controller.discardProjectComposerDrafts(id);
      known = current;
    };
    const stop = observeServiceEvents(signal => services.projects.changes({signal: AbortSignal.any([signal, controller.signal])}), accept);
    void services.projects.snapshot().then(accept).catch(() => {});
    return () => { active = false; stop(); };
  }, [controller, services]);
  const pending = props.pending || !controller || controller.signal.aborted;
  return (
    <ActionBarLayoutProvider
      labels={{
        title: t("actionBar.editInput", "Edit input area"),
        resetGroup: t("actionBar.resetGroup", "Restore group defaults"),
        done: t("actionBar.done", "Done"),
      }}
    >
      <PluginComposerSlot selection={props.selection} disabled={props.running || pending} />
      {props.showPluginSurfaces !== false && <PluginBeforeComposerSlot />}
      <ChatComposer {...props} pending={pending} />
      {props.showPluginSurfaces !== false && <PluginComposerDockSlot />}
    </ActionBarLayoutProvider>
  );
}
