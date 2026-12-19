import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices, observeServiceEvents } from "@yomni/plugin-sdk/application-clients";
import {
  getComposerDraftController,
  publishComposerDraftController,
  useComposerDrafts,
  type ChatComposerProps,
} from "@yomni/plugin-sdk/composer-ui";
import { ComposerInputs, composerInputs } from "./features/chat/composer-inputs";
import { PluginBeforeComposerSlot, useMountedUiSlot, usePluginUi } from "@yomni/ui-runtime";
import { createComposerDraftStore } from "./app/composer-draft-store";
import { mountComposerAttachments } from "./app/composer-attachments";
import { mountComposerDraftEdits } from "./app/composer-draft-edits";
import { ChatComposer } from "./features/chat/ChatComposer";
import { ComposerControls, PluginComposerSlot, PluginComposerDockSlot } from "./features/plugin-ui/PluginComposerSlot";
import "./features/chat/composer.css";

function InputSurfaces({ show, workMode, children }: {
  show: boolean;
  workMode: ChatComposerProps["workMode"];
  children: ReactNode;
}) {
  const platform = useApplicationPlatform();
  const { projectId, sessionId } = usePluginUi({ select: "scope" });
  const active = show && !!sessionId;
  const items = useMountedUiSlot("yomni.composer.before-input", { active });
  const binding = useMemo(
    () => active ? composerInputs(items) : undefined,
    [active, platform, projectId, sessionId, items],
  );
  return (
    <ComposerInputs.Provider value={binding}>
      {active && <PluginBeforeComposerSlot workMode={workMode} binding={binding} />}
      {children}
    </ComposerInputs.Provider>
  );
}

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
    // An editor retained across a live plugin upgrade may still own the
    // previous controller. Keep its per-editor observer until it is released.
    const store = controller as Partial<ReturnType<typeof createComposerDraftStore>>;
    const start = (accept: (ids: ReadonlySet<string>) => void) => {
      let received = false;
      const update = (event: import("@yomni/contracts").ProjectCatalogEvent) => {
        received = true;
        accept(new Set(event.snapshot.items.map(item => item.id)));
      };
      const stop = observeServiceEvents(
        signal => services.projects.changes({ signal: AbortSignal.any([signal, controller.signal]) }),
        update,
      );
      void services.projects.snapshot().then(event => {
        if (!received) update(event);
      }).catch(() => {});
      return stop;
    };
    if (store.watchProjects) return store.watchProjects(start);
    let known: ReadonlySet<string> | undefined;
    let active = true;
    const stop = start(projects => {
      if (!active || controller.signal.aborted) return;
      for (const id of known ?? []) if (!projects.has(id)) controller.discardProjectComposerDrafts(id);
      known = projects;
    });
    return () => { active = false; stop(); };
  }, [controller, services]);
  const pending = props.pending || controller.signal.aborted;
  return (
    <ComposerControls>
      <PluginComposerSlot selection={props.selection} disabled={props.running || pending} />
      <InputSurfaces show={props.showPluginSurfaces !== false} workMode={props.workMode}>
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
      </InputSurfaces>
      {props.showPluginSurfaces !== false && <PluginComposerDockSlot />}
    </ComposerControls>
  );
}
