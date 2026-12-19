import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  PluginUiProvider,
  useApplicationContributions,
  usePluginUi,
} from "@yomni/ui-runtime";
import { useTranslation } from "react-i18next";
import type { ChatComposerProps } from "@yomni/plugin-sdk/composer-ui";
import { useComposerProjectTools } from "./ComposerProjectTools";
import { domainProjectId } from "../../app/project-scope";

export interface ComposerPreparation {
  prepare(
    projectId: string,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<boolean> | undefined;
}
export function useChatComposer(
  project: ChatComposerProps["projectId"],
  sessionId: ChatComposerProps["sessionId"],
  accountKey = "",
  active = true,
) {
  const { i18n } = useTranslation();
  const projectId = domainProjectId(project);
  return useApplicationContributions({
    slot: "yomni.app-conversations.composer",
    context: {
      ...(projectId ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
      locale: i18n.language,
      accountKey,
    },
    active,
    preload: true,
  });
}
export type RestoredComposer = Readonly<{
  sessionId: string | undefined;
  contribution: ReturnType<typeof useChatComposer>;
}>;

const PreparedComposer = createContext<RestoredComposer | undefined>(undefined);

/** Resolve only the slot and component, without mounting an editor or reading a draft. */
export function ComposerSlot({
  projectId, accountKey, sessionId, children,
}: {
  projectId: string;
  accountKey: string;
  sessionId: string;
  children?: React.ReactNode;
}) {
  const contribution = useChatComposer(projectId, sessionId, accountKey, !!sessionId);
  return (
    <PreparedComposer.Provider value={sessionId ? { sessionId, contribution } : undefined}>
      {children}
    </PreparedComposer.Provider>
  );
}

function ComposerScope({
  active,
  editorKey,
  onPrepared,
  props,
  restored,
  rendered,
}: {
  active: boolean;
  editorKey: string;
  onPrepared(id: string, ready: boolean, failed?: boolean): void;
  props: ChatComposerProps;
  restored?: RestoredComposer | undefined;
  rendered: boolean;
}) {
  const ui = usePluginUi({ select: "scope" });
  const slot = useContext(PreparedComposer);
  const prepared = slot?.sessionId === props.sessionId ? slot : undefined;
  const current = useChatComposer(
    props.projectId,
    props.sessionId,
    props.accountKey,
    !restored && !prepared,
  );
  const contribution = restored?.contribution ?? prepared?.contribution ?? current;
  const id = props.sessionId;
  const { ready, error, prepare } = contribution;
  const handles = JSON.stringify(contribution.items.map((item) => item.handle));
  const items = useRef(contribution.items);
  items.current = contribution.items;
  useEffect(() => {
    if (!id || (!ready && !error)) return;
    let current = true;
    void (
      error
        ? Promise.reject(error)
        : (prepare?.(items.current) ?? Promise.resolve())
    ).then(
      () => {
        if (current) onPrepared(id, true);
      },
      () => {
        if (current) onPrepared(id, false, true);
      },
    );
    return () => {
      current = false;
      onPrepared(id, false);
    };
  }, [id, ready, error, prepare, handles, onPrepared]);
  if (!rendered) return null;
  if (contribution.error || (contribution.ready && !contribution.items.length))
    return active ? <span hidden data-composer-unavailable="" /> : null;
  const sessionId = id ?? ui.sessionId;
  const accountKey = props.accountKey ?? "";
  const editor = (
    <Fragment key={editorKey}>
      {contribution.render(contribution.items, active ? { ...props } : { ...props, autoFocus: false })}
    </Fragment>
  );
  return (
    <div className="conversation-editor-view" data-editor-active={active}>
      {ui.projectId === props.projectId && ui.sessionId === sessionId && ui.accountKey === accountKey
        ? editor
        : (
          <PluginUiProvider
            accountKey={accountKey}
            projectId={props.projectId}
            sessionId={sessionId}
            actions={ui.actions}
            openConversation={ui.openConversation}
          >
            {editor}
          </PluginUiProvider>
        )}
    </div>
  );
}

/** Keep recent editor controls mounted in their own session scopes. */
export function ChatComposer({
  editorKey,
  preparationRef,
  retainScopes,
  restored,
  projectTools,
  ...input
}: ChatComposerProps & {
  projectTools: Parameters<typeof useComposerProjectTools>[0];
  editorKey: string;
  preparationRef?: Ref<ComposerPreparation> | undefined;
  retainScopes: boolean;
  restored?: RestoredComposer | undefined;
}) {
  // Connector discovery and shortcut changes belong to the editor. They
  // do not invalidate the transcript, title bar or workbench.
  const tools = useComposerProjectTools(projectTools);
  const props: ChatComposerProps = {
    ...input,
    renderReferenceTools: tools.toolbar,
    inlineChoices: tools.inlineChoices,
    describeReference: tools.describeReference,
  };
  const scope = JSON.stringify([
    props.accountKey,
    domainProjectId(props.projectId),
  ]);
  const prepared = useRef(new Set<string>());
  const pending = useRef<
    { id: string; finish(ready: boolean): void } | undefined
  >(undefined);
  const [requested, setRequested] = useState<{ scope: string; id: string }>();
  const recent = useRef<
    | {
        scope: string;
      editors: ReadonlyMap<string, { editorKey: string; props: ChatComposerProps; restored?: RestoredComposer | undefined }>;
      }
    | undefined
  >(undefined);
  const sessionId = props.sessionId;
  const onPrepared = useCallback(
    (id: string, ready: boolean, failed?: boolean) => {
      if (ready) prepared.current.add(id);
      else prepared.current.delete(id);
      if ((ready || failed) && pending.current?.id === id)
        pending.current.finish(ready);
    },
    [],
  );
  useLayoutEffect(
    () => () => {
      pending.current?.finish(false);
      prepared.current.clear();
    },
    [scope, retainScopes],
  );
  useImperativeHandle(
    preparationRef,
    () => ({
      prepare(projectId, id, signal) {
        if (
          !retainScopes ||
          signal?.aborted ||
          projectId !== props.projectId ||
          prepared.current.has(id) ||
          id === sessionId
        )
          return;
        pending.current?.finish(false);
        setRequested({ scope, id });
        return new Promise<boolean>((resolve) => {
          const cancel = () => finish(false);
          const finish = (ready: boolean) => {
            clearTimeout(deadline);
            signal?.removeEventListener("abort", cancel);
            if (pending.current?.finish === finish) pending.current = undefined;
            resolve(ready);
          };
          const deadline = setTimeout(cancel, 2000);
          pending.current = { id, finish };
          signal?.addEventListener("abort", cancel, { once: true });
        });
      },
    }),
    [props.projectId, retainScopes, scope, sessionId],
  );
  useLayoutEffect(() => {
    if (!retainScopes || !sessionId) {
      recent.current = undefined;
      return;
    }
    const editors = new Map(recent.current?.scope === scope ? recent.current.editors : undefined);
    editors.delete(sessionId);
    editors.set(sessionId, { editorKey, props, restored: restored?.sessionId === sessionId ? restored : undefined });
    if (editors.size > 2) editors.delete(editors.keys().next().value!);
    recent.current = { scope, editors };
  });
  const savedEditors =
    retainScopes && recent.current?.scope === scope
      ? recent.current.editors
      : undefined;
  const next =
    retainScopes && requested?.scope === scope ? requested.id : undefined;
  const sessions = [
    ...new Set([sessionId, ...(next ? [next] : []), ...[...savedEditors?.keys() ?? []].reverse()]),
  ].slice(0, 3).sort();
  return sessions.map((id) => {
    const isActive = id === sessionId;
    const saved = id && !isActive && savedEditors?.get(id);
    return (
      <ComposerScope
        key={JSON.stringify([scope, id])}
        active={isActive}
        rendered={isActive || !!saved}
        editorKey={saved ? saved.editorKey : editorKey}
        onPrepared={onPrepared}
        restored={saved ? saved.restored : id && id === restored?.sessionId ? restored : undefined}
        props={isActive ? props : saved ? saved.props : { ...props, sessionId: id }}
      />
    );
  });
}
