import { useLayoutEffect } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices, observeServiceEvents } from "@yomni/plugin-sdk/application-clients";
import {
  getComposerDraftController,
  publishComposerDraftController,
  useComposerDrafts,
  type ChatComposerProps,
} from "@yomni/plugin-sdk/composer-ui";
import { PluginBeforeComposerSlot } from "@yomni/ui-runtime";
import { createComposerDraftStore } from "./app/composer-draft-store";
import { mountComposerAttachments } from "./app/composer-attachments";
import { mountComposerDraftEdits } from "./app/composer-draft-edits";
import { ChatComposer } from "./features/chat/ChatComposer";
import { ComposerControls, PluginComposerSlot, PluginComposerDockSlot } from "./features/plugin-ui/PluginComposerSlot";
import "./features/chat/composer.css";

/** One data-owning controller is shared by this window/account's mounted input views. */
export default function ComposerView(props: ChatComposerProps & {
  api: { command: { execute(id: string, input: unknown): Promise<unknown> } };
}) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const accountKey = props.accountKey ?? "";
  const controller = useComposerDrafts(accountKey);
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
    props.onDrafts?.(selected);
    return () => {
      props.onDrafts?.(undefined);
      // A session handoff removes the old editor before mounting the new one.
      // Let the incoming editor retain its account's draft owner in this commit.
      queueMicrotask(release);
    };
  }, [accountKey, platform]);
  useLayoutEffect(() => {
    if (controller.signal.aborted) return;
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
  const pending = props.pending || controller.signal.aborted;
  return (
    <ComposerControls>
      <PluginComposerSlot selection={props.selection} disabled={props.running || pending} />
      {props.showPluginSurfaces !== false && <PluginBeforeComposerSlot workMode={props.workMode} />}
      <ChatComposer
        {...props}
        pending={pending}
        onResumeNotice={async text => {
          try {
            await props.api.command.execute("yomni.toast.show", { level: "warning", text });
          } catch (cause) {
            await services.diagnostics.failure("conversation.resume.notice", cause, 1, props.sessionId);
          }
        }}
      />
      {props.showPluginSurfaces !== false && <PluginComposerDockSlot />}
    </ComposerControls>
  );
}
